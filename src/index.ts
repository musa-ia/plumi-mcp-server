#!/usr/bin/env node
/**
 * MCP server for the Plumi GCSE and A-Level question bank. Read-only, stdio.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { registerPlumiTools } from "./tools.js";

function createServer(): McpServer {
  const server = new McpServer({ name: "plumi-mcp-server", version: "1.0.0" });
  registerPlumiTools(server);
  return server;
}

serveStdio(createServer);
console.error("plumi-mcp-server running on stdio");
