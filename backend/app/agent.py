from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from typing import Any, AsyncIterator, Dict, List, Optional

from anthropic import Anthropic
from sqlalchemy.orm import Session

from app.policy import build_system_prompt
from app.tools.registry import ANTHROPIC_TOOLS, TOOL_NAME_TO_FN


def _load_api_key() -> Optional[str]:
    # Preferred: env var (Docker/prod). Accepts CLAUDE_API_KEY or the SDK-standard
    # ANTHROPIC_API_KEY. Optional fallback: local api-key.txt for convenience.
    for var in ("ANTHROPIC_API_KEY", "CLAUDE_API_KEY"):
        key = os.getenv(var)
        # If the env var is present (even empty), respect it and do not fall back to file.
        if key is not None:
            key = key.strip()
            return key or None
    repo_root = Path(__file__).resolve().parents[2]
    candidate = repo_root / "api-key.txt"
    if candidate.exists():
        return candidate.read_text(encoding="utf-8").strip() or None
    return None


async def stream_chat(
    *, db: Optional[Session], messages: List[Dict[str, Any]], locale_hint: Optional[str], user_id: str
) -> AsyncIterator[bytes]:
    """
    Stateless agent loop: client sends full conversation each turn.
    Streams assistant tokens via SSE; executes tools when the model requests them.
    user_id: Authenticated user ID (required for reservations).
    """
    api_key = _load_api_key()
    if not api_key:
        yield _sse("error", {"type": "error", "message": "Missing CLAUDE_API_KEY (or ANTHROPIC_API_KEY) (set env var)."})
        yield _sse("done", {"type": "done"})
        return

    model = os.getenv("ANTHROPIC_MODEL", "claude-opus-4-8")
    client = Anthropic(api_key=api_key)

    system_prompt = build_system_prompt(locale_hint)
    # Anthropic puts the system prompt in a top-level param; messages are user/assistant only.
    working_messages: List[Dict[str, Any]] = list(messages)

    try:
        max_tool_rounds = 8
        for _round in range(max_tool_rounds):
            # Run one streamed model step. If it ends with tool_use, execute and continue.
            with client.messages.stream(
                model=model,
                max_tokens=4096,
                system=system_prompt,
                tools=ANTHROPIC_TOOLS,
                messages=working_messages,
            ) as stream:
                for event in stream:
                    if event.type == "content_block_delta" and getattr(event.delta, "type", None) == "text_delta":
                        yield _sse("delta", {"type": "delta", "text": event.delta.text})
                    await asyncio.sleep(0)
                response = stream.get_final_message()

            # Append the assistant turn (text + any tool_use blocks) to history.
            working_messages.append({"role": "assistant", "content": response.content})

            # No tools requested: done.
            if response.stop_reason != "tool_use":
                break

            tool_results: List[Dict[str, Any]] = []
            for block in response.content:
                if getattr(block, "type", None) != "tool_use":
                    continue

                tool_name = block.name
                yield _sse("tool_status", {"type": "tool_status", "status": "running", "tool": tool_name})

                fn = TOOL_NAME_TO_FN.get(tool_name)
                if not fn:
                    result = {"error": "unknown_tool", "tool": tool_name}
                else:
                    args = block.input if isinstance(block.input, dict) else {}
                    if db is None:
                        result = {"error": "db_unavailable"}
                    elif tool_name == "reserve_inventory":
                        from app.tools.tool_impl import reserve_inventory

                        result = reserve_inventory(db, args, user_id=user_id)
                    elif tool_name == "get_current_user":
                        from app.tools.tool_impl import get_current_user

                        result = get_current_user(db, args, user_id=user_id)
                    else:
                        result = fn(db, args)

                yield _sse("tool_status", {"type": "tool_status", "status": "done", "tool": tool_name})
                tool_results.append(
                    {
                        "type": "tool_result",
                        "tool_use_id": block.id,
                        "content": json.dumps(result, ensure_ascii=False),
                    }
                )

            # Feed tool results back as the next user turn so the model can respond.
            working_messages.append({"role": "user", "content": tool_results})
    except Exception as e:
        # Always surface errors to the UI; otherwise the browser looks “stuck”.
        yield _sse("error", {"type": "error", "message": f"Agent error: {type(e).__name__}: {e}"})
    finally:
        yield _sse("done", {"type": "done"})


def _sse(event: str, data: Dict[str, Any]) -> bytes:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode("utf-8")
