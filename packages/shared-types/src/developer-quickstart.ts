/** Copyable examples shared by the developer page and the developer docs API. */
export function developerQuickStartCommands(origin: string) {
  const endpoint = `${origin.replace(/\/$/, "")}/api/v1`;
  const auth = '-H "Authorization: Bearer $OPENMAKE_API_KEY"';
  const messages = [{ role: "user", content: "Hello!" }];
  const request = (stream: boolean) => [
    `curl${stream ? " -N" : ""} ${endpoint}/chat/completions`,
    auth,
    '-H "Content-Type: application/json"',
    `-d '${JSON.stringify({ model: "MODEL_ID_FROM_LIST", messages, ...(stream ? { stream: true } : {}) })}'`,
  ].join(" \\\n  ");
  return {
    models: `curl ${endpoint}/models \\\n  ${auth}`,
    chatCompletion: request(false),
    streaming: request(true),
  };
}
