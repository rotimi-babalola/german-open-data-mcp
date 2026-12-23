import {
  ALL_PACK_NAMES,
  KEY_HEADERS,
  PACKS_HEADER,
  resolveRequestConfig,
} from "../../../src/core/config.js";
import { DEFAULT_VERSION, PROJECT_REPO_URL } from "../../../src/core/http.js";
import { SERVER_NAME, STATUS_RESOURCE_URI, summarizeServerTools } from "../../../src/server.js";
import siteConfig from "../../site.config.json";

export const SITE_ORIGIN = siteConfig.origin;
export const MCP_ENDPOINT_URL = `${SITE_ORIGIN}/mcp`;
export const FILTERED_MCP_URL = `${MCP_ENDPOINT_URL}?packs=geo,weather`;
export const SERVERDEX_LISTING_URL =
  "https://serverdex.io/server/io-github-rotimi-babalola-opende-mcp?utm_source=badge";
export const SERVERDEX_BADGE_URL = "https://serverdex.io/brand/badge.svg";
export const SERVERDEX_BADGE_ALT = "OpenDE MCP – listed on Serverdex";
export const SERVER_VERSION = DEFAULT_VERSION;
export const DEFAULT_TOOL_COUNT =
  summarizeServerTools(resolveRequestConfig()).registeredTools.length;
export const DEFAULT_PACK_COUNT = ALL_PACK_NAMES.filter((pack) => pack !== "keyed").length;
export const SUPPORTED_PACKS = [...ALL_PACK_NAMES, "all"] as const;

export { KEY_HEADERS, PACKS_HEADER, PROJECT_REPO_URL, SERVER_NAME, STATUS_RESOURCE_URI };

export const CLIENT_SNIPPETS = {
  antigravity: JSON.stringify({ mcpServers: { opende: { serverUrl: MCP_ENDPOINT_URL } } }, null, 2),
  claudeDesktop: JSON.stringify(
    { mcpServers: { opende: { command: "npx", args: ["-y", "mcp-remote", MCP_ENDPOINT_URL] } } },
    null,
    2,
  ),
  cursor: JSON.stringify({ mcpServers: { opende: { url: MCP_ENDPOINT_URL } } }, null, 2),
  vsCode: JSON.stringify({ servers: { opende: { type: "http", url: MCP_ENDPOINT_URL } } }, null, 2),
  openCode: JSON.stringify(
    {
      $schema: "https://opencode.ai/config.json",
      mcp: {
        servers: {
          opende: {
            type: "remote",
            url: MCP_ENDPOINT_URL,
          },
        },
      },
    },
    null,
    2,
  ),
  openCodeCli: `opencode mcp add opende --url ${MCP_ENDPOINT_URL}`,
  packsUrl: JSON.stringify({ mcpServers: { opende: { url: FILTERED_MCP_URL } } }, null, 2),
  packsHeader: JSON.stringify(
    {
      mcpServers: {
        opende: { url: MCP_ENDPOINT_URL, headers: { [PACKS_HEADER]: "geo,weather,mobility" } },
      },
    },
    null,
    2,
  ),
  keyedHeaders: JSON.stringify(
    {
      mcpServers: {
        opende: {
          url: MCP_ENDPOINT_URL,
          headers: {
            [KEY_HEADERS.tankerkoenig]: "your-tankerkoenig-key",
            [KEY_HEADERS.bundestagDip]: "your-bundestag-dip-key",
            [KEY_HEADERS.lobbyregister]: "your-lobbyregister-key",
          },
        },
      },
    },
    null,
    2,
  ),
} as const;

export interface StandardClientCard {
  id: "antigravity" | "claudeDesktop" | "cursor" | "vsCode";
  name: string;
  configFile: string;
  code: string;
  showClaudeConnectorNote?: boolean;
}

export const STANDARD_CLIENT_CARDS: readonly StandardClientCard[] = [
  {
    id: "antigravity",
    name: "Antigravity",
    configFile: "mcp_config.json",
    code: CLIENT_SNIPPETS.antigravity,
  },
  {
    id: "claudeDesktop",
    name: "Claude Desktop",
    configFile: "claude_desktop_config.json",
    code: CLIENT_SNIPPETS.claudeDesktop,
    showClaudeConnectorNote: true,
  },
  {
    id: "cursor",
    name: "Cursor",
    configFile: ".cursor/mcp.json",
    code: CLIENT_SNIPPETS.cursor,
  },
  {
    id: "vsCode",
    name: "VS Code",
    configFile: ".vscode/mcp.json",
    code: CLIENT_SNIPPETS.vsCode,
  },
] as const;
