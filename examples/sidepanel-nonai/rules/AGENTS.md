# Sidepanel Example Agent Rules

1. **Pass the active workspace path**: Whenever opening Sidepanel Example via `open_sidepanel`, pass this conversation's exact active workspace or linked Git worktree directory as `workspace`. Never guess another repository path.
2. **Handle Connect Workspace requests**: When you receive a `[Sidepanel Example · Connect Workspace]` message containing a `bind_token`, immediately call `open_sidepanel` with this conversation's active `workspace` path and forward that `bind_token` so the open side panel binds in place.
