// An OpenAI-compatible gateway (spec 6.4.1): LiteLLM, vLLM, LM Studio, Ollama's /v1 and the like. The classifier's
// Messages-style call becomes a `{baseUrl}/chat/completions` request with plain fetch, and the reply comes back in the
// shape the classifier reads. Three extras go with it: structured output as a JSON schema, `reasoning_effort: "none"`
// (a reasoning model answers at once, as Haiku does at low effort; Ollama's qwen3 otherwise thinks for minutes), and
// the call's temperature (OpenAI's reasoning models take none but 1). A server that refuses any (a 400 or 422) gets
// the call again without them, from then on, and the classifier's lenient JSON reading takes the answer.
import type { MessagesClient } from './classifier';

/**
 * Where the request goes: `/chat/completions` under the base as given (`https://host/v1`, `https://host/openai`), or
 * under `/v1` for a bare origin (`https://host`), the path every OpenAI-compatible server answers on. A query stays last.
 */
export function chatUrl(baseUrl: string): string {
  const u = new URL(baseUrl.trim());
  return `${u.origin}${u.pathname.replace(/\/+$/, '') || '/v1'}/chat/completions${u.search}`;
}

export function openAiCompatible(baseUrl: string, apiKey?: string): MessagesClient {
  const url = chatUrl(baseUrl);
  // A server that echoes the request back in an error must not put the key in a log or a thrown message.
  const redact = (s: string) => (apiKey ? s.split(apiKey).join('[key]') : s);
  let extrasOk = true; // until the server says otherwise
  const post = (body: unknown, signal?: AbortSignal) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(apiKey && { authorization: `Bearer ${apiKey}` }) },
      body: JSON.stringify(body),
      signal
    });

  return {
    messages: {
      async create(p, options) {
        const body: Record<string, unknown> = {
          model: p.model,
          max_tokens: p.max_tokens,
          messages: [...(p.system ? [{ role: 'system', content: p.system }] : []), ...p.messages]
        };
        const schema = p.output_config?.format?.schema;
        const extras = extrasOk
          ? { ...body, ...(p.temperature !== undefined && { temperature: p.temperature }), reasoning_effort: 'none', ...(schema && { response_format: { type: 'json_schema', json_schema: { name: 'verdict', strict: true, schema } } }) }
          : body;
        let res = await post(extras, options?.signal);
        if (extras !== body && (res.status === 400 || res.status === 422)) {
          extrasOk = false;
          res = await post(body, options?.signal);
        }
        // The status and the server's message, with the key taken out should the server have echoed it.
        if (!res.ok) throw new Error(`The gateway answered ${res.status}: ${redact(await res.text().catch(() => '')).slice(0, 300)}`);
        const choice = ((await res.json()) as { choices?: { message?: { content?: unknown }; finish_reason?: string }[] }).choices?.[0];
        const text = typeof choice?.message?.content === 'string' ? choice.message.content : '';
        return { content: [{ type: 'text', text }], stop_reason: choice?.finish_reason === 'content_filter' ? 'refusal' : 'end_turn' };
      }
    }
  };
}
