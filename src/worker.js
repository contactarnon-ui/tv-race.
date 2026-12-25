import { DurableObject } from "cloudflare:workers";

// One Room per 4-digit code: relays messages between the TV and the phone.
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // answers "ping" by itself, so both sides can tell a live connection from a dead one
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request) {
    const query = new URL(request.url).searchParams;
    const role = query.get("role");
    if (query.get("game") === "namal") return this.fetchTwo(query, role);
    const [client, server] = Object.values(new WebSocketPair());
    const tvs = this.ctx.getWebSockets("tv");

    if (role === "tv") {
      // a new TV page (reload, or switching game) takes over the room
      for (const old of tvs) { try { old.close(4000, "replaced"); } catch (e) {} }
      this.ctx.acceptWebSocket(server, ["tv"]);
      if (this.ctx.getWebSockets("pad").length) {
        server.send(JSON.stringify({ t: "join" }));
        this.toAll("pad", JSON.stringify({ t: "tvback" }));
      }
    } else {
      if (!tvs.length) { // no TV with this code
        server.accept();
        server.send(JSON.stringify({ t: "notv" }));
        server.close(4004, "no tv");
      } else {
        // single player: a new phone replaces the old one
        for (const old of this.ctx.getWebSockets("pad")) { try { old.close(4000, "replaced"); } catch (e) {} }
        this.ctx.acceptWebSocket(server, ["pad"]);
        this.toAll("tv", JSON.stringify({ t: "join" }));
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  // "namal": two phones in one room. Each phone keeps its player number (1 or 2) when it reconnects.
  fetchTwo(query, role) {
    const [client, server] = Object.values(new WebSocketPair());
    const tvs = this.live("tv");
    if (role === "tv") {
      for (const old of tvs) { try { old.close(4000, "replaced"); } catch (e) {} }
      this.ctx.acceptWebSocket(server, ["tv", "two"]);
      for (const n of [1, 2]) if (this.live("p" + n).length) server.send(JSON.stringify({ t: "join", n }));
      this.toAll("pad", JSON.stringify({ t: "tvback" }));
    } else {
      const id = "id-" + (query.get("id") || "").replace(/\W/g, "").slice(0, 20);
      const refuse = (t, code) => { server.accept(); server.send(JSON.stringify({ t })); server.close(code, t); };
      const mine = this.live(id)[0];
      let n = mine ? (this.ctx.getTags(mine).includes("p2") ? 2 : 1) : [1, 2].find(k => !this.live("p" + k).length);
      if (!tvs.length) refuse("notv", 4004);
      else if (!n) refuse("full", 4005);
      else {
        if (mine) { try { mine.close(4000, "replaced"); } catch (e) {} }
        this.ctx.acceptWebSocket(server, ["pad", "two", "p" + n, id]);
        server.send(JSON.stringify({ t: "you", n }));
        this.toAll("tv", JSON.stringify({ t: "join", n }));
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  live(tag) { return this.ctx.getWebSockets(tag).filter(w => w.readyState === 1); }

  toAll(tag, msg) {
    for (const ws of this.ctx.getWebSockets(tag)) { try { ws.send(msg); } catch (e) {} }
  }

  webSocketMessage(ws, msg) {
    const tags = this.ctx.getTags(ws), isTv = tags.includes("tv");
    if (msg === "ping") { ws.send("pong"); return; }
    if (tags.includes("two") && !isTv && typeof msg === "string" && msg[0] === "{" && msg.length < 400) {
      if (msg.length > 2) this.toAll("tv", '{"n":' + (tags.includes("p2") ? 2 : 1) + "," + msg.slice(1));
      return;
    }
    this.toAll(isTv ? "pad" : "tv", msg);
  }

  webSocketClose(ws) {
    const isTv = this.ctx.getTags(ws).includes("tv");
    const tags = this.ctx.getTags(ws);
    if (tags.includes("two")) { try { ws.close(1000, "bye"); } catch (e) {} }
    if (tags.includes("two") && !isTv) {
      const n = tags.includes("p2") ? 2 : 1;
      if (!this.live("p" + n).some(p => p !== ws)) this.toAll("tv", JSON.stringify({ t: "leave", n }));
      return;
    }
    if (isTv) {
      if (this.ctx.getWebSockets("tv").filter(t => t !== ws).length === 0)
        this.toAll("pad", JSON.stringify({ t: "tvgone" }));
    }
    else if (this.ctx.getWebSockets("pad").filter(p => p !== ws).length === 0)
      this.toAll("tv", JSON.stringify({ t: "leave" }));
  }

  webSocketError(ws) { this.webSocketClose(ws); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
      const room = url.searchParams.get("room") || "";
      if (!/^\d{4}$/.test(room)) return new Response("Bad room", { status: 400 });
      return env.ROOM.get(env.ROOM.idFromName((url.searchParams.get("game") === "namal" ? "namal-" : "") + room)).fetch(request);
    }
    // voice maker: passes the owner's request to Gemini when the browser may not call it directly. Nothing is stored.
    if (url.pathname === "/namal/tts" && request.method === "POST") {
      const key = request.headers.get("x-goog-api-key") || "";
      if (!key || request.headers.get("origin") !== url.origin) return new Response("Forbidden", { status: 403 });
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", { method: "POST", headers: { "x-goog-api-key": key, "content-type": "application/json" }, body: request.body });
      return new Response(r.body, { status: r.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
    }
    return env.ASSETS.fetch(request);
  },
};
