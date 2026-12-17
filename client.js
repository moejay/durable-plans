const protocol = "2026-07-28";
export async function rpc(method, params = {}) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "Mcp-Method": method,
    "MCP-Protocol-Version": protocol,
  };
  if (method === "tools/call" || method === "resources/read")
    headers["Mcp-Name"] = params.name ?? params.uri;
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": protocol,
    "io.modelcontextprotocol/clientInfo": { name: "review-cli", version: "0.1.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const res = await fetch("http://127.0.0.1:8787/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method,
      params: { ...params, _meta },
    }),
  });
  const body = await res.json();
  if (body.error) throw Error(body.error.message);
  return body.result;
}
export async function tool(name, args) {
  const result = await rpc("tools/call", { name: "session_" + name, arguments: args });
  if (result.isError) throw Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
}
