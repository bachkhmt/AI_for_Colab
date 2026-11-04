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

from fastmcp import Client, FastMCP
from colab_mcp.session import ColabSessionProxy


def emit(value):
    print(json.dumps(value, ensure_ascii=True), flush=True)


def open_in_sidebar(url, *args, **kwargs):
    emit({"method": "browser/open", "params": {"url": url}})
    return True


async def main():
    logging.basicConfig(level=logging.ERROR, stream=sys.stderr)
    webbrowser.open_new = open_in_sidebar
    proxy = ColabSessionProxy()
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
                    result = await asyncio.wait_for(dispatch(), timeout=timeout)
                    emit({"id": message["id"], "result": result})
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
