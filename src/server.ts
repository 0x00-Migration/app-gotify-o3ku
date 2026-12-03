// Dopame backend for Gotify: a thin Bun wrapper around the bundled Go
// server binary.
//
// The Go server (gotify/server, SQLite-backed) is the real backend: it
// owns the user accounts, applications, messages and the live stream.
// This wrapper only:
//   - finds the bundled binary (bin/gotify-server, shipped into the
//     package via the backend `files` list),
//   - spawns it with its working directory set to the app data dir (so
//     data/gotify.db, data/images and data/plugins live under
//     ACDE_APP_DATA and survive restarts),
//   - waits for its /health endpoint,
//   - serves the app port, proxying every HTTP request and the /stream
//     WebSocket to the Go server (forwarding cookies so the session the
//     page logged in with is the session the Go server sees).
//
// The Go server creates its default admin user (admin/admin) on first run
// when the data dir is empty; the README tells the user to change it.
//
// No Node/Bun APIs are needed by the Go binary itself; this wrapper runs
// on Bun (the 1.2.3 backend model).
import {spawn, type Subprocess} from "bun";
import {chmod} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
// src/server.ts in the repo and .acde/backend/src/server.ts in the
// package both sit one level below the repo/package root, so the binary
// is at the same relative path in both layouts.
const BINARY = path.resolve(here, "..", "bin", "gotify-server");

const APP_PORT = Number(process.env.PORT ?? "3000");
const GO_HOST = "127.0.0.1";

// Pick a port for the Go server. Do NOT probe a free port with
// node:net listen(0): the acde runtime preload intercepts listen() and
// address(), so the probe returns port 0 under it — the wrapper then
// passed GOTIFY_SERVER_PORT=0 to Go and health-checked :0, which always
// fails, crash-looping the backend (found in the real-session test). A
// random port in a high range is enough; on the rare collision Go fails
// to bind, the wrapper exits, and the runtime restarts it with a new
// port.
function pickPort(): number {
    return 30000 + Math.floor(Math.random() * 30000);
}

async function waitForHealth(port: number, timeoutMs = 20000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        try {
            const res = await fetch(`http://${GO_HOST}:${port}/health`, {
                signal: AbortSignal.timeout(2000),
            });
            if (res.ok) return;
        } catch {
            // not up yet
        }
        if (Date.now() > deadline) {
            throw new Error(`Go server did not answer /health within ${timeoutMs}ms`);
        }
        await Bun.sleep(250);
    }
}

const HOP_BY_HOP = new Set([
    "connection",
    "keep-alive",
    "proxy-connection",
    "transfer-encoding",
    "upgrade",
    "te",
    "trailer",
    "proxy-authorization",
]);

function proxyHeaders(req: Request, goPort: number): Headers {
    const headers = new Headers();
    for (const [name, value] of req.headers) {
        // Hop-by-hop headers stay with the wrapper. The Origin header is
        // also dropped: it is the acde runtime's loopback origin (e.g.
        // 127.0.0.1:3000), which Go's CORS rejects, but the browser's
        // same-origin check already happened at the wrapper (the page and
        // the wrapper are the same origin), so Go never needs to see it.
        // Dropping it makes the app work no matter which loopback origin
        // the runtime serves the page from; without an Origin, Go lets
        // the request through.
        if (!HOP_BY_HOP.has(name.toLowerCase()) && name.toLowerCase() !== "origin") {
            headers.set(name, value);
        }
    }
    headers.set("host", `${GO_HOST}:${goPort}`);
    return headers;
}

async function proxyHttp(req: Request, goPort: number): Promise<Response> {
    const url = new URL(req.url);
    const target = `http://${GO_HOST}:${goPort}${url.pathname}${url.search}`;
    const res = await fetch(target, {
        method: req.method,
        headers: proxyHeaders(req, goPort),
        body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
        // @ts-expect-error duplex is required for streaming request bodies
        duplex: "half",
        redirect: "manual",
    });
    const headers = new Headers();
    for (const [name, value] of res.headers) {
        if (!HOP_BY_HOP.has(name.toLowerCase())) headers.set(name, value);
    }
    return new Response(res.body, {status: res.status, headers});
}

// --- WebSocket bridge for /stream -------------------------------------
// The page opens ws(s)://<app origin>/stream with its session cookie.
// Bun.serve upgrades the browser side; this bridge opens a second socket
// to the Go server (forwarding the cookie) and relays frames both ways
// until either side closes.

interface Peer {
    goWs: WebSocket;
    queue: Array<string | ArrayBuffer>;
}

const peers = new Map<object, Peer>();

function main(): void {
    let go: Subprocess | undefined;
    let goPort = 0;

    const startGo = async (): Promise<number> => {
        goPort = pickPort();
        // Be forgiving about the executable bit: the package copy may not
        // preserve it.
        await chmod(BINARY, 0o755).catch(() => {});
        const dataDir = process.env.ACDE_APP_DATA ?? process.cwd();
        console.log(`[gotify] starting Go server on ${GO_HOST}:${goPort}, data dir ${dataDir}`);
        go = spawn([BINARY], {
            cwd: dataDir,
            env: {
                ...process.env,
                GOTIFY_SERVER_PORT: String(goPort),
                // The page origin is http://localhost:3000 under the acde
                // runtime (its log says pages reach the app port "or
                // localhost:3000"), while the documented acde page origin
                // is http://acde.local — and Gotify's default CORS
                // alloworigins is empty, so it 403s every request the page
                // makes (login included). Allow the origins the runtime
                // may serve the page from; each entry is compiled as a
                // regex and matched unanchored against the lowercased
                // Origin, hence the alternation and escaped dots. (The
                // proxy also drops the Origin header, so Go normally never
                // sees one; this is belt and braces.)
                GOTIFY_SERVER_CORS_ALLOWORIGINS: "http://(localhost:3000|127\\.0\\.0\\.1:3000|acde\\.local)",
            },
            stdout: "inherit",
            stderr: "inherit",
        });
        go.exited.then((code) => {
            console.error(`[gotify] Go server exited with code ${code}; stopping wrapper`);
            process.exit(code ?? 1);
        });
        await waitForHealth(goPort);
        console.log(`[gotify] Go server is up on ${GO_HOST}:${goPort}`);
        return goPort;
    };

    const ready = startGo();

    Bun.serve({
        port: APP_PORT,
        async fetch(req, server) {
            await ready;
            const url = new URL(req.url);
            if (url.pathname === "/stream") {
                const cookie = req.headers.get("cookie") ?? undefined;
                if (server.upgrade(req, {data: {cookie}})) return;
                return new Response("WebSocket upgrade failed", {status: 500});
            }
            return proxyHttp(req, goPort);
        },
        websocket: {
            open(ws) {
                const {cookie} = ws.data as {cookie?: string};
                const goWs = new WebSocket(`ws://${GO_HOST}:${goPort}/stream`, {
                    headers: cookie ? {Cookie: cookie} : {},
                });
                const peer: Peer = {goWs, queue: []};
                peers.set(ws, peer);
                goWs.addEventListener("open", () => {
                    for (const msg of peer.queue) goWs.send(msg);
                    peer.queue = [];
                });
                goWs.addEventListener("message", (ev) => {
                    try {
                        ws.send(ev.data);
                    } catch {
                        // browser side already gone
                    }
                });
                const closeBoth = () => {
                    try {
                        ws.close();
                    } catch {
                        // already closed
                    }
                };
                goWs.addEventListener("close", closeBoth);
                goWs.addEventListener("error", closeBoth);
            },
            message(ws, message) {
                const peer = peers.get(ws);
                if (!peer) return;
                if (peer.goWs.readyState === WebSocket.OPEN) {
                    peer.goWs.send(message);
                } else {
                    peer.queue.push(message as string | ArrayBuffer);
                }
            },
            close(ws) {
                const peer = peers.get(ws);
                if (peer) {
                    peer.goWs.close();
                    peers.delete(ws);
                }
            },
        },
    });

    console.log(`[gotify] wrapper listening on :${APP_PORT}`);
    void ready.then((port) =>
        console.log(`[gotify] wrapper proxying to Go on :${port}`)
    );
}

main();
