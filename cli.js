import { tool } from "./client.js";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
const file = ".session.json",
  read = (path) => readFileSync(path, "utf8");
const [command, ...args] = process.argv.slice(2);
if (command === "demo") {
  const documents = ["Plan.md", "Check-in.html", "Scope.txt"].map((path) => ({
    path,
    content: read("demo/" + path),
  }));
  const session = await tool("create", { title: "The first review", documents });
  if (existsSync(file))
    writeFileSync(".session-" + JSON.parse(read(file)).id + ".json", read(file), { mode: 0o600 });
  writeFileSync(file, JSON.stringify(session), { mode: 0o600 });
  console.log(session.url);
} else {
  const { key, id, url } = JSON.parse(read(file));
  const auth = { key, id };
  let result;
  switch (command) {
    case "url":
      result = url;
      break;
    case "read":
      result = await tool("read", { ...auth, after: Number(args[0] || 0) });
      break;
    case "inbox":
    case "wait":
      result = await tool("wait", {
        ...auth,
        after: Number(args[0] || 0),
        seconds: command === "wait" ? 20 : 0,
      });
      break;
    case "reply":
      result = await tool("respond", { ...auth, replyTo: Number(args[0]), message: args[1] });
      break;
    case "revise": {
      const [base, replyTo, message, ...paths] = args;
      const documents = paths.map((path) => ({ path, content: read(path) }));
      result = await tool("respond", {
        ...auth,
        base: Number(base),
        ...(Number(replyTo) ? { replyTo: Number(replyTo) } : {}),
        message,
        documents,
      });
      break;
    }
    case "close":
      result = await tool("close", { ...auth, message: args[0] });
      break;
    default:
      throw Error("Use demo, url, read, inbox, wait, reply, revise or close");
  }
  console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
}
