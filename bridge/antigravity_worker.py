"""Google Antigravity SDK worker. Only JSON lines go to stdout.

Runs in the bridge's persistent local Python virtualenv that has
`google-antigravity`. The agent receives no built-in tools: its only tool server
is the bridge's loopback notebook MCP endpoint, protected by a per-chat bearer
token. Notebook policy stays in the bridge (SidebarService), exactly as for the
OpenCode provider.
"""
import asyncio
import json
import os
import sys

_stdout = sys.stdout
sys.stdout = sys.stderr  # SDK/library prints must never corrupt the JSON protocol.


def emit(**message):
    _stdout.write(json.dumps(message, ensure_ascii=False) + '\n')
    _stdout.flush()


def thinking_level(effort, ThinkingLevel):
    if not effort:
        return None
    try:
        return ThinkingLevel(effort)
    except ValueError:
        return None


def content_from(parts, Image):
    items = []
    for part in parts:
        if part.get('type') == 'text':
            items.append(part['text'])
        elif part.get('type') == 'image':
            import base64
            header, data = part['url'].split(',', 1)
            items.append(Image(data=base64.b64decode(data), mime_type=header[5:header.index(';')]))
        else:
            raise ValueError('Định dạng đính kèm này chưa được Antigravity hỗ trợ.')
    return items if len(items) != 1 else items[0]


async def main():
    from google.antigravity import (Agent, CapabilitiesConfig, GeminiAPIEndpoint, GeminiModelOptions,
                                    Image, LocalAgentConfig, ModelTarget, ThinkingLevel, VertexEndpoint)
    from google.antigravity import policy
    from google.antigravity.types import McpStreamableHttpServer, SessionContinuationMode

    loop = asyncio.get_running_loop()
    lines = asyncio.Queue()

    def read_stdin():
        for line in sys.stdin:
            loop.call_soon_threadsafe(lines.put_nowait, line)
        loop.call_soon_threadsafe(lines.put_nowait, None)

    loop.run_in_executor(None, read_stdin)

    agent = None
    turn = None
    stack = None

    async def run_turn(turn_id, content):
        try:
            response = await agent.chat(content)
            async for token in response:
                emit(event='delta', turnId=turn_id, text=token)
            emit(event='done', turnId=turn_id)
        except asyncio.CancelledError:
            emit(event='done', turnId=turn_id, interrupted=True)
        except Exception as error:  # noqa: BLE001 - reported to the sidebar.
            emit(event='error', turnId=turn_id, message=str(error) or error.__class__.__name__)

    while True:
        line = await lines.get()
        if line is None:
            break
        try:
            request = json.loads(line)
            op = request['op']
            if op == 'start':
                config = request['config']
                notebook = McpStreamableHttpServer(
                    name='notebook', url=config['mcpUrl'], headers={'Authorization': f"Bearer {config['token']}"},
                    timeout=15.0, sse_read_timeout=130.0)
                options = GeminiModelOptions(thinking_level=thinking_level(config.get('effort'), ThinkingLevel))
                endpoint = None
                if os.environ.get('GOOGLE_GENAI_USE_VERTEXAI') or os.environ.get('GOOGLE_GENAI_USE_ENTERPRISE'):
                    endpoint = VertexEndpoint(options=options)
                else:
                    endpoint = GeminiAPIEndpoint(api_key=os.environ.get('GEMINI_API_KEY'), options=options)
                kwargs = {}
                if config.get('model'):
                    kwargs['model'] = ModelTarget(name=config['model'], endpoint=endpoint)
                agent_config = LocalAgentConfig(
                    system_instructions=config['instructions'],
                    capabilities=CapabilitiesConfig(enabled_tools=[]),
                    mcp_servers=[notebook],
                    policies=[policy.deny_all(), *policy.allow(notebook)],
                    workspaces=[config['cwd']],
                    conversation_id=config['conversationId'],
                    session_continuation_mode=SessionContinuationMode.CREATE_OR_RESUME,
                    save_dir=os.path.join(config['cwd'], 'sessions'),
                    **kwargs)
                agent = Agent(agent_config)
                await agent.__aenter__()
                emit(event='ready', conversationId=agent.conversation_id or config['conversationId'])
            elif op == 'chat':
                if agent is None or (turn and not turn.done()):
                    raise RuntimeError('Antigravity chưa sẵn sàng hoặc đang trả lời.')
                turn = asyncio.create_task(run_turn(request['turnId'], content_from(request['parts'], Image)))
            elif op == 'interrupt':
                if agent is not None and turn and not turn.done():
                    try:
                        await agent.conversation.cancel()
                    finally:
                        turn.cancel()
            elif op == 'close':
                break
        except Exception as error:  # noqa: BLE001
            emit(event='error', turnId=request.get('turnId') if isinstance(request, dict) else None,
                 message=str(error) or error.__class__.__name__)

    if turn and not turn.done():
        turn.cancel()
    if agent is not None:
        try:
            await agent.__aexit__(None, None, None)
        except Exception:  # noqa: BLE001
            pass


if __name__ == '__main__':
    try:
        asyncio.run(main())
    except Exception as error:  # noqa: BLE001
        emit(event='fatal', message=str(error) or error.__class__.__name__)
        sys.exit(1)
