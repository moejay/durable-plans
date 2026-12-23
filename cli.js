import { tool } from "./client.js";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
const file = ".session.json",
  read = (path) => readFileSync(path, "utf8");
const [command, ...args] = process.argv.slice(2);
const usage = `Usage: node cli.js COMMAND

  demo                                 Start a new review on the local server
  url                                  Show the current review link
  inbox [cursor]                       Check for feedback
  wait [cursor]                        Wait up to 20 seconds for feedback
  read [cursor]                        Get documents and events
  reply EVENT_ID "message"             Reply without changing the documents
  revise BASE EVENT_ID "message" FILE...  Reply and publish changed files
  close [message]                      Close the review

Use read to find the current revision (BASE) and the comment ID (EVENT_ID).
For a revision without a reply, use 0 as EVENT_ID.
Walkthrough: skill/references/turns.md`;

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

async function main() {
  if (!command || ["help", "-h", "--help"].includes(command)) return console.log(usage);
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
    return;
  }
  if (!["url", "read", "inbox", "wait", "reply", "revise", "close"].includes(command))
    return fail("Unknown command. Run node cli.js --help to see the available commands.");
  const validId = (value, min) => /^\d+$/.test(value) && Number.isSafeInteger(+value) && +value >= min;
  if (
      (command === "reply" && (!validId(args[0], 1) || !args[1]?.trim())) ||
      (command === "revise" && (!validId(args[0], 1) || !validId(args[1], 0) || !args[2]?.trim() || !args[3])) ||
      (["read", "inbox", "wait"].includes(command) && args.length && !validId(args[0], 0))
  )
    return fail(`Check the arguments for ${command}.\n${usage}`);
  if (!existsSync(file))
    return fail("No local review here. Return to the review directory or run npm run demo to create one.");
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
  }
  console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
}

try {
  await main();
} catch (error) {
  if (error.cause?.code === "ECONNREFUSED")
    fail("Can't reach the local review server. Run npm start in another terminal and try again.");
  else if (error.code === "ENOENT")
    fail("File not found. Check the file name and your working directory.");
  else if (error instanceof SyntaxError)
    fail("Couldn't read review data. Check the local server and your .session.json file. Keep that file private.");
  else fail(`Review command failed: ${error.message}`);
}
