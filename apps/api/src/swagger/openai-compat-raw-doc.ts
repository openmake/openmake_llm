/**
 * `/api/v1/chat/completions` 원본 호출 모드(raw)의 공개 계약 문구 — 구현은 routes/openai-compat-raw.
 *
 * 여기 적은 보장은 `__tests__/routes/openai-compat-raw-contract.routes.test.ts` 가 고정한다.
 * 보장을 바꾸면 이 문구·시험·`npm run contracts:export` 산출물을 함께 바꾼다.
 */

export const RAW_HEADER_PARAMETER = {
    name: 'X-OpenMake-Raw',
    in: 'header',
    required: false,
    schema: { type: 'string', example: '1' },
    description: 'Set to `1` to call the requested model directly (raw mode, see the description above). '
        + '`true` and `yes` also work; any other value, or no header, selects the default mode. Body field `openmake: { "raw": true }` is equivalent.',
} as const;

export const RAW_MODE_DESCRIPTION = [
    '**Default mode** runs the OpenMake chat pipeline: the server adds its own system prompt, stores the conversation in a server session and answers the last `user` message.',
    'A request with `tools`, or with tool calls or `tool` results in `messages`, is a **tool conversation**. In default mode it is a single model call:\n'
        + '- The server system prompt comes first and the `system` messages are appended to it. All other `messages` keep their order, count and `role`, including those after the last `user` message.\n'
        + '- `tool_call_id` and the `id`, name and arguments of assistant `tool_calls` are forwarded. `tools` are forwarded with the complete `parameters` JSON Schema. Images in `user` messages are kept.\n'
        + '- `temperature` and `max_tokens` are forwarded (`top_p` and `stop` to local models only).\n'
        + '- The `user` message is stored once per question: a request that returns the results of tool calls issued by the previous response does not store it again. Send those calls back with the same `id` and `name`.\n'
        + '- `finish_reason` is `length` when the output was cut off, by the token limit or because the model stream ended early. Tool calls whose arguments were cut off or are empty are then left out.\n'
        + '- `usage` in a non-streaming response is the token count reported by the model.\n'
        + '- Agents, built-in tools, memory and `files` are not used.',
    '**Raw mode** (`X-OpenMake-Raw: 1`) calls the requested model only. Guarantees:',
    '- No system prompt, persona, memory, built-in tool or session is added, and no fallback model is used.\n'
        + '- `messages` keep their order, count and `role`. The last message may be a `tool` result.\n'
        + '- `tool_call_id` and the `id`, name and arguments of assistant `tool_calls` are forwarded (arguments are re-serialized JSON).\n'
        + '- `tools` are forwarded with name, description and the complete `parameters` JSON Schema, unchanged (nested `properties`, `items`, `enum`, `type` lists, `$defs`, ...). '
        + 'Local models enforce the schema (`strict`) unless `function.strict` is `false`; a `$ref` that cannot be resolved is removed for them.\n'
        + '- `tool_choice` is forwarded to local models when `tools` is not empty.\n'
        + '- Streaming: the first chunk has `delta.role`, text arrives as `delta.content`, then all tool calls arrive complete in one '
        + '`delta.tool_calls` chunk (`index`, `id`, `type`, `function.name`, full `function.arguments` string). The last chunk has `finish_reason` '
        + '(`tool_calls`, `length` or `stop`) and `usage`, followed by `data: [DONE]`.\n'
        + '- Truncated output (token limit, or a model stream that ended early): `finish_reason` is `length`. Tool calls whose arguments were cut off or are empty are left out; other calls completed before the cut are kept. '
        + '`tool_calls` therefore means every call is complete.\n'
        + '- A failure after streaming started is sent as `data: {"error": {...}}` followed by `data: [DONE]`, without a `finish_reason`.',
    'In raw mode and for tool conversations `max_tokens` must be a positive integer, `temperature` and `top_p` numbers, and `stop` a string or an array of strings; other values are rejected with 400. This applies to raw mode without tools as well. Earlier `tool_calls` may carry `arguments` as a JSON string or as an object; a string that is not valid JSON is sent as an empty object.',
    'Current limits of raw mode (may be lifted; do not rely on them):',
    '- `tool_choice`, `top_p` and `stop` are not forwarded to external provider models.\n'
        + '- With a local model that returns no separate reasoning, text written before the tool calls may be missing from the response.\n'
        + '- Only text content is forwarded; image parts are dropped.\n'
        + '- For the default local model, the oldest messages may be dropped when the prompt exceeds the server context budget.',
].join('\n\n');

/** 스트리밍에서 도구 호출이 오는 꼴 — id·created·model 은 줄였다 */
export const RAW_STREAM_EXAMPLE = [
    'data: {"object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}',
    'data: {"object":"chat.completion.chunk","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read","arguments":"{\\"path\\":\\"a.txt\\"}"}}]},"finish_reason":null}]}',
    'data: {"object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
    'data: [DONE]',
].join('\n\n');
