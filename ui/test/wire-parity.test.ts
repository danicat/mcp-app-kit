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
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import {
  EXTENSION_ID,
  registerAppTool,
  RESOURCE_MIME_TYPE,
  RESOURCE_URI_META_KEY,
} from "@modelcontextprotocol/ext-apps/server";

interface CapturedRegistration {
  name: string;
  config: {
    _meta?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

interface GoWireSnapshot {
  extensionId: string;
  resourceMimeType: string;
  withResourceMeta: Record<string, unknown>;
  appOnlyMeta: Record<string, unknown>;
}

const TEST_RESOURCE_URI = "ui://parity-app/view.html";

async function collectGoWireSnapshot(): Promise<GoWireSnapshot> {
  const repoRoot = resolve(import.meta.dirname, "..", "..");
  const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-wire-parity-"));
  const mainGoPath = join(tmpDir, "main.go");

  const goSource = `package main

import (
	"encoding/json"
	"fmt"
	"os"

	"github.com/danicat/mcp-app-kit/mcpui"
)

func main() {
	withResource, err := mcpui.ToolMeta(mcpui.ToolMetaOptions{
		ResourceURI: ${JSON.stringify(TEST_RESOURCE_URI)},
		Visibility:  []string{"model", "app"},
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "ToolMeta(withResource): %v\\n", err)
		os.Exit(1)
	}

	appOnly, err := mcpui.ToolMeta(mcpui.ToolMetaOptions{
		Visibility: []string{"app"},
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "ToolMeta(appOnly): %v\\n", err)
		os.Exit(1)
	}

	payload := map[string]any{
		"extensionId":      mcpui.UIExtensionID,
		"resourceMimeType": mcpui.AppResourceMIME,
		"withResourceMeta": withResource,
		"appOnlyMeta":      appOnly,
	}
	if err := json.NewEncoder(os.Stdout).Encode(payload); err != nil {
		fmt.Fprintf(os.Stderr, "encode: %v\\n", err)
		os.Exit(1)
	}
}
`;

  try {
    await writeFile(mainGoPath, goSource, "utf8");
    const stdout = execFileSync("go", ["run", mainGoPath], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return JSON.parse(stdout) as GoWireSnapshot;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

describe("cross-SDK wire parity (Go mcpui vs @modelcontextprotocol/ext-apps)", () => {
  it("matches exact constants and _meta keys emitted by registerAppTool()", async () => {
    const captured: CapturedRegistration[] = [];
    const mockServer = {
      registerTool(
        name: string,
        config: Record<string, unknown>,
        _cb: unknown,
      ): Record<string, unknown> {
        captured.push({ name, config });
        return {};
      },
    };

    // 1. Tool with ui.resourceUri + visibility
    registerAppTool(
      mockServer as unknown as Parameters<typeof registerAppTool>[0],
      "open_parity_app",
      {
        description: "Open parity view",
        _meta: {
          ui: {
            resourceUri: TEST_RESOURCE_URI,
            visibility: ["model", "app"],
          },
        },
      },
      async () => ({ content: [{ type: "text", text: "ok" }] }),
    );

    // 2. App-only tool without resourceUri
    registerAppTool(
      mockServer as unknown as Parameters<typeof registerAppTool>[0],
      "parity_app_action",
      {
        description: "App-only action",
        _meta: {
          ui: {
            visibility: ["app"],
          },
        },
      },
      async () => ({ content: [{ type: "text", text: "ok" }] }),
    );

    assert.equal(captured.length, 2);
    const jsWithResourceMeta = captured[0]?.config._meta;
    const jsAppOnlyMeta = captured[1]?.config._meta;
    assert.ok(jsWithResourceMeta, "Expected _meta from registerAppTool(withResource)");
    assert.ok(jsAppOnlyMeta, "Expected _meta from registerAppTool(appOnly)");

    // Run Go mcpui.ToolMeta + constants in the repository module
    const goWire = await collectGoWireSnapshot();

    // Constants exact parity
    assert.equal(EXTENSION_ID, "io.modelcontextprotocol/ui");
    assert.equal(RESOURCE_MIME_TYPE, "text/html;profile=mcp-app");
    assert.equal(RESOURCE_URI_META_KEY, "ui/resourceUri");
    assert.equal(goWire.extensionId, EXTENSION_ID);
    assert.equal(goWire.resourceMimeType, RESOURCE_MIME_TYPE);

    // Tool with resourceUri: exact key & value parity (_meta.ui.resourceUri AND _meta["ui/resourceUri"])
    assert.equal(
      Object.hasOwn(jsWithResourceMeta, RESOURCE_URI_META_KEY),
      true,
      "Official Node SDK registerAppTool must emit legacy ui/resourceUri key",
    );
    assert.equal(
      Object.hasOwn(goWire.withResourceMeta, RESOURCE_URI_META_KEY),
      true,
      "Go mcpui.ToolMeta must emit legacy ui/resourceUri key matching @modelcontextprotocol/ext-apps",
    );
    assert.deepStrictEqual(
      Object.keys(goWire.withResourceMeta).sort(),
      Object.keys(jsWithResourceMeta).sort(),
    );
    assert.deepStrictEqual(goWire.withResourceMeta, jsWithResourceMeta);

    // App-only tool without resourceUri: exact key & value parity (no stray ui/resourceUri key)
    assert.equal(Object.hasOwn(jsAppOnlyMeta, RESOURCE_URI_META_KEY), false);
    assert.equal(Object.hasOwn(goWire.appOnlyMeta, RESOURCE_URI_META_KEY), false);
    assert.deepStrictEqual(
      Object.keys(goWire.appOnlyMeta).sort(),
      Object.keys(jsAppOnlyMeta).sort(),
    );
    assert.deepStrictEqual(goWire.appOnlyMeta, jsAppOnlyMeta);
  });
});
