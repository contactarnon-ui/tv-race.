import { DurableObject } from "cloudflare:workers";

// One Room per 4-digit code: relays messages between the TV and the phone.
export class Room extends DurableObject {
  async fetch(request) {
    const role = new URL(request.url).searchParams.get("role");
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

  toAll(tag, msg) {
    for (const ws of this.ctx.getWebSockets(tag)) { try { ws.send(msg); } catch (e) {} }
  }

  webSocketMessage(ws, msg) {
    const isTv = this.ctx.getTags(ws).includes("tv");
    this.toAll(isTv ? "pad" : "tv", msg);
  }

  webSocketClose(ws) {
    const isTv = this.ctx.getTags(ws).includes("tv");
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
      return env.ROOM.get(env.ROOM.idFromName(room)).fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
