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

package auth

import (
	"context"

	"github.com/danicat/mcp-app-kit/mcpui"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// GetSettingsInput is the input payload for app_get_settings.
type GetSettingsInput struct{}

// ConfigureEnterpriseInput is the input payload for app_configure_enterprise_auth.
type ConfigureEnterpriseInput struct {
	Project  string `json:"project"`
	Location string `json:"location,omitempty"`
}

// RefreshAuthInput is the input payload for app_refresh_auth.
type RefreshAuthInput struct {
	ExpectedBackend Backend `json:"expected_backend,omitempty"`
}

// RegisterAuthTools registers the three app-only authentication tools on s:
// app_get_settings, app_configure_enterprise_auth, and app_refresh_auth.
func RegisterAuthTools(s *mcp.Server, store *Store) {
	mcpui.AddAppTool(s, &mcp.Tool{
		Name:        "app_get_settings",
		Title:       "Get Settings",
		Description: "Return the current secret-free authentication status and .env file path.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, _ GetSettingsInput) (*mcp.CallToolResult, SettingsPayload, error) {
		if store == nil {
			return mcpui.ErrorResult("authentication store is not configured"), SettingsPayload{}, nil
		}
		payload := store.Settings()
		return mcpui.StructuredResult(payload.Auth.Detail, payload)
	})

	mcpui.AddAppTool(s, &mcp.Tool{
		Name:        "app_configure_enterprise_auth",
		Title:       "Configure Enterprise Auth",
		Description: "Save Gemini Enterprise project and location settings to the plugin .env file without running a live probe.",
	}, func(_ context.Context, _ *mcp.CallToolRequest, in ConfigureEnterpriseInput) (*mcp.CallToolResult, SettingsPayload, error) {
		if store == nil {
			return mcpui.ErrorResult("authentication store is not configured"), SettingsPayload{}, nil
		}
		payload, err := store.ConfigureEnterprise(in.Project, in.Location)
		if err != nil {
			return mcpui.ErrorResult("%v", err), SettingsPayload{}, nil
		}
		return mcpui.StructuredResult(payload.Auth.Detail, payload)
	})

	mcpui.AddAppTool(s, &mcp.Tool{
		Name:        "app_refresh_auth",
		Title:       "Refresh and Verify Auth",
		Description: "Reload the plugin .env file, validate the expected backend, and run a bounded live verification probe.",
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in RefreshAuthInput) (*mcp.CallToolResult, SettingsPayload, error) {
		if store == nil {
			return mcpui.ErrorResult("authentication store is not configured"), SettingsPayload{}, nil
		}
		payload, err := store.RefreshAndProbe(ctx, in.ExpectedBackend)
		if err != nil {
			return mcpui.ErrorResult("%v", err), SettingsPayload{}, nil
		}
		return mcpui.StructuredResult(payload.Auth.Detail, payload)
	})
}
