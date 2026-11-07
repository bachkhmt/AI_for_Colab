"""In-memory client of Google's Colab MCP. Only JSON goes to stdout.

Runs in the package's uv environment. Browser-open requests are routed to the
extension so the MCP connection attaches to the notebook that owns this chat.
"""
import asyncio
import contextlib
import json
import logging
import sys
import webbrowser

import websockets
from fastmcp import Client, FastMCP
from colab_mcp import session as colab_session
from websockets.exceptions import ConnectionClosed
from websockets.typing import Subprotocol


MAX_COLAB_MESSAGE_BYTES = 8 * 1024 * 1024


class ColabBrowserDisconnected(Exception):
    pass


class SidebarWebSocketServer(colab_session.ColabWebSocketServer):
    def __init__(self):
        super().__init__()
        self.disconnected = asyncio.Event()
        self.close_code = None

    async def __aenter__(self):
        # The pinned Colab server uses the default 1 MiB limit. Plots are
        # base64-encoded in JSON, so even a single cell can exceed it.
        self._server = await websockets.serve(
            self._connection_handler,
            host=self.host,
            port=0,
            subprotocols=[Subprotocol("mcp")],
            origins=self.allowed_origins,
            process_request=self._validate_authorization,
            max_size=MAX_COLAB_MESSAGE_BYTES,
        )
        self.port = self._server.sockets[0].getsockname()[1]
        return self

    async def _read_from_socket(self, websocket):
        try:
            await super()._read_from_socket(websocket)
        except ConnectionClosed as error:
            self.close_code = error.sent.code if error.sent else websocket.close_code

    async def _connection_handler(self, websocket):
        if self.connection_lock.locked():
            return await super()._connection_handler(websocket)
        try:
            await super()._connection_handler(websocket)
        finally:
            self.disconnected.set()


async def wait_for_colab(dispatch, server, timeout):
    if server.disconnected.is_set():
        raise ColabBrowserDisconnected
    operation = asyncio.create_task(dispatch())
    disconnected = asyncio.create_task(server.disconnected.wait())
    tasks = (operation, disconnected)
    try:
        done, _ = await asyncio.wait(tasks, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
        if operation in done:
            return operation.result()
        if disconnected in done:
            raise ColabBrowserDisconnected
        raise TimeoutError
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


def emit(value):
    print(json.dumps(value, ensure_ascii=True), flush=True)


def open_in_sidebar(url, *args, **kwargs):
    emit({"method": "browser/open", "params": {"url": url}})
    return True


async def main():
    logging.basicConfig(level=logging.ERROR, stream=sys.stderr)
    webbrowser.open_new = open_in_sidebar
    # The upstream proxy has no server factory option. This worker hosts one
    # proxy per process and reuses upstream authorization and routing.
    colab_session.ColabWebSocketServer = SidebarWebSocketServer
    proxy = colab_session.ColabSessionProxy()
    try:
        await proxy.start_proxy_server()
        server = FastMCP(name="ColabSidebar")
        server.mount(proxy.proxy_server)
        for middleware in proxy.middleware:
            server.add_middleware(middleware)
        async with Client(server) as client:
            emit({"method": "ready", "params": {}})
            while True:
                line = await asyncio.to_thread(sys.stdin.readline)
                if not line:
                    break
                message = None
                try:
                    message = json.loads(line)
                    method = message["method"]
                    params = message.get("params", {})
                    timeout = params.get("timeoutMs", 120_000) / 1000
                    async def dispatch():
                        if method == "tools/list":
                            tools = await client.list_tools()
                            return {"tools": [tool.model_dump(mode="json", by_alias=True, exclude_none=True) for tool in tools]}
                        if method == "tools/call":
                            response = await client.call_tool(params["name"], params.get("arguments", {}), raise_on_error=False)
                            result = {
                                "content": [item.model_dump(mode="json", by_alias=True, exclude_none=True) for item in response.content],
                                "isError": response.is_error,
                            }
                            if response.structured_content is not None:
                                result["structuredContent"] = response.structured_content
                            return result
                        raise ValueError(f"Unsupported method: {method}")
                    result = await wait_for_colab(dispatch, proxy.wss, timeout)
                    emit({"id": message["id"], "result": result})
                except ColabBrowserDisconnected:
                    code = "COLAB_OUTPUT_TOO_LARGE" if proxy.wss.close_code == 1009 else "COLAB_DISCONNECTED"
                    emit({"id": message["id"], "error": {"code": code, "message": "Colab browser WebSocket closed."}})
                    break
                except TimeoutError:
                    emit({"id": message["id"], "error": {"code": "COLAB_TIMEOUT", "message": "Colab operation timed out. Reconnect the notebook; do not automatically repeat edits or execution."}})
                    # A canceled frontend operation may still be running remotely.
                    # Do not consume queued requests on this transport.
                    break
                except Exception as error:
                    emit({"id": (message or {}).get("id"), "error": {"message": str(error)}})
    finally:
        with contextlib.suppress(Exception):
            await proxy.cleanup()


if __name__ == "__main__":
    asyncio.run(main())
