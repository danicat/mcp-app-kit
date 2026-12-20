// Copyright 2026 Daniela Petruzalek
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LoopbackFetchError, fetchLoopback } from "../dist/loopback.js";

describe("loopback fetch helper", () => {
  it("attaches bearer token, preserves custom headers, and returns OK responses", async () => {
    let seenUrl = "";
    let seenAuth = "";
    let seenCustom = "";
    let seenSignal: AbortSignal | undefined;

    const fakeFetch: typeof fetch = async (input, init) => {
      seenUrl = String(input);
      const headers = new Headers(init?.headers);
      seenAuth = headers.get("Authorization") ?? "";
      seenCustom = headers.get("X-Client") ?? "";
      seenSignal = init?.signal ?? undefined;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const res = await fetchLoopback("http://127.0.0.1:43210/api/layers", {
      token: "secret-session-token",
      action: "Load canvas layer",
      headers: { "X-Client": "paint-studio" },
      fetchImpl: fakeFetch,
    });

    assert.equal(res.status, 200);
    assert.equal(seenUrl, "http://127.0.0.1:43210/api/layers");
    assert.equal(seenAuth, "Bearer secret-session-token");
    assert.equal(seenCustom, "paint-studio");
    assert.ok(seenSignal);
    assert.deepEqual(await res.json(), { ok: true });
  });

  it("wraps bare TypeError('Failed to fetch') into actionable network LoopbackFetchError", async () => {
    const fakeFetch: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };

    await assert.rejects(
      fetchLoopback("http://127.0.0.1:43210/api/doc", {
        action: "Load document",
        fetchImpl: fakeFetch,
      }),
      (err: unknown) => {
        assert.ok(err instanceof LoopbackFetchError);
        assert.equal(err.causeKind, "network");
        assert.equal(err.status, undefined);
        assert.equal(err.action, "Load document");
        assert.equal(err.url, "http://127.0.0.1:43210/api/doc");
        assert.doesNotMatch(err.message, /Failed to fetch/);
        assert.match(err.message, /Load document failed:/);
        assert.match(err.detail, /loopback server/i);
        assert.match(err.recovery, /Re-open/i);
        return true;
      },
    );
  });

  it("classifies CORS errors distinctly with actionable recovery", async () => {
    const fakeFetch: typeof fetch = async () => {
      throw new TypeError("Blocked by CORS policy: No Access-Control-Allow-Origin header");
    };

    await assert.rejects(
      fetchLoopback("http://127.0.0.1:43210/api/assets", {
        action: "Fetch asset",
        fetchImpl: fakeFetch,
      }),
      (err: unknown) => {
        assert.ok(err instanceof LoopbackFetchError);
        assert.equal(err.causeKind, "cors");
        assert.match(err.detail, /CORS/i);
        assert.match(err.recovery, /Re-open/i);
        return true;
      },
    );
  });

  it("classifies request timeouts into actionable timeout LoopbackFetchError", async () => {
    const fakeFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new DOMException("Timed out", "TimeoutError"));
        });
      });

    await assert.rejects(
      fetchLoopback("http://127.0.0.1:43210/api/slow", {
        action: "Compile sprite atlas",
        timeoutMs: 30,
        fetchImpl: fakeFetch,
      }),
      (err: unknown) => {
        assert.ok(err instanceof LoopbackFetchError);
        assert.equal(err.causeKind, "timeout");
        assert.match(err.message, /Compile sprite atlas failed:/);
        assert.match(err.detail, /did not respond/i);
        assert.match(err.recovery, /still running/i);
        return true;
      },
    );
  });

  it("classifies HTTP 401 and 403 as auth errors with server JSON message extraction", async () => {
    const fake401: typeof fetch = async () =>
      new Response(JSON.stringify({ error: "Session token expired" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });

    await assert.rejects(
      fetchLoopback("http://127.0.0.1:43210/api/save", {
        action: "Save file",
        fetchImpl: fake401,
      }),
      (err: unknown) => {
        assert.ok(err instanceof LoopbackFetchError);
        assert.equal(err.causeKind, "auth");
        assert.equal(err.status, 401);
        assert.match(err.detail, /Session token expired/);
        assert.match(err.recovery, /fresh local session token/i);
        return true;
      },
    );

    const fake403: typeof fetch = async () =>
      new Response("Workspace path outside root", { status: 403 });

    await assert.rejects(
      fetchLoopback("http://127.0.0.1:43210/api/read", {
        action: "Read file",
        fetchImpl: fake403,
      }),
      (err: unknown) => {
        assert.ok(err instanceof LoopbackFetchError);
        assert.equal(err.causeKind, "auth");
        assert.equal(err.status, 403);
        assert.match(err.detail, /Workspace path outside root/);
        assert.match(err.recovery, /workspace binding/i);
        return true;
      },
    );
  });

  it("classifies HTTP 404 and 500 as http errors and ignores raw HTML error pages", async () => {
    const fake404: typeof fetch = async () =>
      new Response("<html><body>Not Found</body></html>", { status: 404 });

    await assert.rejects(
      fetchLoopback("http://127.0.0.1:43210/api/missing", {
        action: "Load sprite",
        fetchImpl: fake404,
      }),
      (err: unknown) => {
        assert.ok(err instanceof LoopbackFetchError);
        assert.equal(err.causeKind, "http");
        assert.equal(err.status, 404);
        assert.doesNotMatch(err.detail, /<html>/);
        assert.match(err.detail, /not found/i);
        return true;
      },
    );

    const fake500: typeof fetch = async () =>
      new Response(JSON.stringify({ message: "SQLite database is locked" }), {
        status: 500,
      });

    await assert.rejects(
      fetchLoopback("http://127.0.0.1:43210/api/query", {
        action: "Query metrics",
        fetchImpl: fake500,
      }),
      (err: unknown) => {
        assert.ok(err instanceof LoopbackFetchError);
        assert.equal(err.causeKind, "http");
        assert.equal(err.status, 500);
        assert.match(err.detail, /SQLite database is locked/);
        assert.match(err.recovery, /server logs/i);
        return true;
      },
    );
  });

  it("rejects non-positive timeoutMs with RangeError", async () => {
    await assert.rejects(
      fetchLoopback("http://127.0.0.1:43210/api/ping", {
        timeoutMs: 0,
        fetchImpl: async () => new Response("ok"),
      }),
      RangeError,
    );
  });
});
