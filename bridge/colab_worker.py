"""In-memory client of Google's Colab MCP. Only JSON goes to stdout.

Runs in the bridge's persistent local Python virtualenv. Browser-open requests
are routed to the extension so the MCP connection attaches to the notebook that
owns this chat.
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


# A reply above MAX_RESULT_BYTES is refused on its own. Only a frame above
# MAX_COLAB_MESSAGE_BYTES still closes the notebook connection.
MAX_RESULT_BYTES = 8 * 1024 * 1024
MAX_COLAB_MESSAGE_BYTES = 64 * 1024 * 1024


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
            # Loopback needs no keepalive. A sleeping computer or a busy tab
            # would miss the 20 second pong and lose the notebook.
            ping_interval=None,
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
            if self.close_code is None:
                self.close_code = websocket.close_code
            self.disconnected.set()


async def wait_for_colab(operation, server):
    """Wait as long as the notebook connection lives. The bridge owns every deadline."""
    if server.disconnected.is_set():
        operation.close()
        raise ColabBrowserDisconnected
    task = asyncio.create_task(operation)
    disconnected = asyncio.create_task(server.disconnected.wait())
    try:
        await asyncio.wait((task, disconnected), return_when=asyncio.FIRST_COMPLETED)
        if task.done():
            return task.result()
        raise ColabBrowserDisconnected
    finally:
        for pending in (task, disconnected):
            pending.cancel()
        await asyncio.gather(task, disconnected, return_exceptions=True)


def emit(value):
    print(json.dumps(value, ensure_ascii=True), flush=True)


def exceeds_result_limit(result):
    # The escaped length is an upper bound, so most replies are measured once.
    if len(json.dumps(result)) <= MAX_RESULT_BYTES:
        return False
    return len(json.dumps(result, ensure_ascii=False).encode("utf-8", "surrogatepass")) > MAX_RESULT_BYTES


async def dispatch(client, method, params):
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


def disconnect_code(server):
    return "COLAB_OUTPUT_DISCONNECTED" if server.close_code == 1009 else "COLAB_DISCONNECTED"


async def report_disconnect(server, requests):
    """Tell the bridge at once, after the calls that were open have been answered."""
    await server.disconnected.wait()
    await asyncio.gather(*requests, return_exceptions=True)
    emit({"method": "disconnected", "params": {"code": disconnect_code(server)}})


async def handle(client, server, line):
    """Answer one request. Requests run independently, so a long cell never blocks a read."""
    request_id = None
    try:
        message = json.loads(line)
        request_id = message["id"]
        result = await wait_for_colab(dispatch(client, message["method"], message.get("params", {})), server)
        if exceeds_result_limit(result):
            emit({"id": request_id, "error": {"code": "COLAB_OUTPUT_TOO_LARGE", "message": "Colab reply is too large."}})
        else:
            emit({"id": request_id, "result": result})
    except ColabBrowserDisconnected:
        emit({"id": request_id, "error": {"code": disconnect_code(server), "message": "Colab browser WebSocket closed."}})
    except Exception as error:
        emit({"id": request_id, "error": {"message": str(error)}})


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
            requests = set()
            watcher = asyncio.create_task(report_disconnect(proxy.wss, requests))
            try:
                while line := await asyncio.to_thread(sys.stdin.readline):
                    task = asyncio.create_task(handle(client, proxy.wss, line))
                    requests.add(task)
                    task.add_done_callback(requests.discard)
            finally:
                watcher.cancel()
                for task in requests:
                    task.cancel()
                await asyncio.gather(*requests, return_exceptions=True)
    finally:
        with contextlib.suppress(Exception):
            await proxy.cleanup()


if __name__ == "__main__":
    asyncio.run(main())
