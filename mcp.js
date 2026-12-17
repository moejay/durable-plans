import { data } from "./dist/generated.js";
import {reviewId,reviewerTools} from './review-id.js';
const version = "2026-07-28",
  prefix = "io.modelcontextprotocol/";
const info = { name: "durable-plans", version: "0.1.0" };
const capabilities = { tools: {}, resources: {} };
const str = { type: "string" },
  int = { type: "integer", minimum: 0 };
const object = (properties, required) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const documents = {
  type: "array",
  items: {...object({path:str,content:str,url:{...str,description:'HTTP(S) sandbox preview, instead of content. / means this server’s homepage.'}},['path']),oneOf:[{required:['url']},{required:['content']}]},
};
const unit={type:'number',minimum:0,maximum:1};
const pin={...object({selector:{type:'string',maxLength:1024},x:unit,y:unit,w:unit,h:unit,viewportWidth:int,viewportHeight:int},[]),anyOf:[{required:['selector']},{required:['x','y']}],description:'Use selector alone for an element in connected previews (unique #id, .class or direct-child path). Optional normalized x,y,w,h are relative to the element; without selector they are viewport-relative.'};
const identity={review:str,name:{type:'string',maxLength:30},clientId:{...str,description:'Stable anonymous alias for this reviewer across calls and renames. Reuse it.'}};
const tool = (name, description, fields, required = []) => {
  const handle = name === "create" ? {} : { id: str, key: str };
  return {
    name: "session_" + name,
    description,
    inputSchema: object({ ...handle, ...fields }, [...Object.keys(handle), ...required]),
  };
};
const tools = [
  tool(
    "create",
    "Open a review. Share only url. Mix {path,content} for .md/.txt/.html with {path,url} for sandbox previews.",
    { title: str, documents },
    ["title", "documents"],
  ),
  tool("read", "Read files and events, optionally since cursor or at an older version.", {
    after: int,
    version: int,
  }),
  tool(
    "wait",
    "Events after cursor. Wait 0–25 seconds.",
    { after: int, seconds: { ...int, maximum: 25 } },
    ["after"],
  ),
  tool(
    "respond",
    "Reply to event ID; optionally upsert files with base revision.",
    { message: str, replyTo: int, base: int, documents },
    ["message"],
  ),
  tool("close", "Make read-only with optional final note.", { message: str }),
  {name:'review_read',description:'As a reviewer, read files and threads by shared URL or review ID. No owner key.',
    inputSchema:object({review:str,version:int,after:int},['review'])},
  {name:'review_wait',description:'Watch a shared review for replies after a cursor, up to 25s.',
    inputSchema:object({review:str,after:int,seconds:{...int,maximum:25}},['review','after'])},
  {name:'review_comment',description:'Comment, ask, request an edit, reply, quote or pin on the latest revision. Send message, or kind=response with questionnaire payload instead.',
    inputSchema:object({...identity,base:int,path:str,kind:{type:'string',enum:['comment','question','edit','reply','response']},message:str,quote:str,pin,replyTo:int,payload:{type:['object','array']}},['review','name','base','path'])},
  {name:'review_participate',description:'Join or rename: supply clientId, omit name to reroll. Reuse person.name and clientId to leave, approve/withdraw latest revision (base), move pointer (base, path, pin) or comment. Online for 60s per action.',
    inputSchema:object({...identity,base:int,path:str,pin,action:{type:'string',enum:['join','leave','approve','withdraw','move']}},['review','action'])},
];
export async function mcp(req, call, origin) {
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  let body;
  try {
    body = await req.json();
  } catch {}
  const { method, id, params: p = {} } = body ?? {};
  const json = (fields) =>
    Response.json(
      { jsonrpc: "2.0", id: id ?? null, ...fields },
      { headers: { "Cache-Control": "no-store" } },
    );
  const error = (code, message) => json({ error: { code, message } });
  if (!body || body.jsonrpc !== "2.0" || typeof method !== "string" || !p || typeof p !== "object")
    return error(-32600, "Invalid request");
  if (id == null) return new Response(null, { status: 202 });
  const meta = p._meta?.[prefix + "protocolVersion"];
  const modern = !!meta || method === "server/discover" || method.startsWith("skills/");
  const answer = (value, cache = true) =>
    json({
      result: modern
        ? {
            resultType: "complete",
            ...(cache ? { ttlMs: 60000, cacheScope: "private" } : {}),
            ...value,
          }
        : value,
    });
  const header = req.headers.get("Mcp-Method"),
    name = req.headers.get("Mcp-Name");
  if ((header && header !== method) || (name && name !== (p.name ?? p.uri)))
    return error(-32602, "Mismatched request headers");
  if (method === "server/discover")
    return answer({
      supportedVersions: [version],
      capabilities: { ...capabilities, extensions: { [prefix + "skills"]: {} } },
      _meta: { [prefix + "serverInfo"]: info },
    });
  if (method === "initialize")
    return json({
      result: {
        protocolVersion: ["2025-03-26", "2025-06-18", "2025-11-25"].includes(p.protocolVersion)
          ? p.protocolVersion
          : "2025-11-25",
        serverInfo: info,
        capabilities,
      },
    });
  if (method === "ping") return answer({}, false);
  if (method === "skills/list") return answer({ skills: [data.skill] });
  if (method === "skills/get" && p.uri === data.skill.uri) return answer({ skill: data.skill });
  if (method === "resources/list")
    return answer({
      resources: data.skill.resources.map(({ uri }) => ({
        uri,
        name: uri.split("/").pop(),
        mimeType: "text/markdown",
      })),
    });
  if (method === "resources/templates/list") return answer({ resourceTemplates: [] });
  if (method === "resources/read" && Object.hasOwn(data.files, p.uri))
    return answer({
      contents: [{ uri: p.uri, text: data.files[p.uri], mimeType: "text/markdown" }],
    });
  if (["skills/get", "resources/read"].includes(method)) return error(-32002, "Not found");
  if (method === "tools/list") return answer({ tools });
  if (method !== "tools/call") return error(-32601, "Method not found");
  const def = tools.find((t) => t.name === p.name),
    args = p.arguments ?? {};
  if (!def || def.inputSchema.required.some((k) => args[k] == null))
    return error(-32602, "Unknown tool or missing fields");
  const reviewing=reviewerTools.includes(p.name);
  if(reviewing && Object.keys(args).some(k=>!Object.hasOwn(def.inputSchema.properties,k)))return error(-32602,'Unexpected reviewer fields');
  const op = reviewing ? p.name : p.name.slice(8),
    session = reviewing ? reviewId(args.review) : op === "create" ? crypto.randomUUID() : args.id;
  if(!session)return error(-32602,'Use a shared review link or ID');
  try {
    const output = await call(session, op, reviewing?{...args,namespace:req.headers.get('X-Reviewer-Namespace')}:args);
    if (output.error) throw Error(output.error);
    if (op === "create") Object.assign(output, { id: session, url: `${origin}/r/${session}` });
    return answer(
      { content: [{ type: "text", text: JSON.stringify(output) }], isError: false },
      false,
    );
  } catch (e) {
    return answer({ content: [{ type: "text", text: e.message }], isError: true }, false);
  }
}
