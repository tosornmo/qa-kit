// Stand-in for the API under test. Point API_BASE_URL at a real environment to test it instead.
import http from "node:http";

const users = new Map([["1", { id: "1", name: "Ada" }]]);
const port = Number(process.env.PORT || 3200);
http.createServer((request, response) => {
  const send = (status, body) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };
  const match = request.url.match(/^\/users\/(\w+)$/);
  if (request.url === "/health") return send(200, { status: "ok" });
  if (request.method === "GET" && request.url === "/users") return send(200, [...users.values()]);
  if (request.method === "GET" && match) return users.has(match[1]) ? send(200, users.get(match[1])) : send(404, { error: "not found" });
  send(404, { error: "not found" });
}).listen(port, "127.0.0.1");
