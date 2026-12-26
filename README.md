# Jerry

Jerry is an open-source, local-first desktop AI agent built with Electron, React, Node.js, and SQLite. It supports background scheduling, Gmail and Google Calendar automation, Word and spreadsheet document generation, persistent memory, local LLMs through Ollama or LM Studio, and flexible MCP integrations.

## Download & Install (Windows)
1. Download **`Jerry-Setup-<version>.exe`** from the GitHub Releases page (or build it locally with `npm run desktop:installer`).
2. Run the installer, choose an install directory, and launch **Jerry** from your Desktop or Start Menu.
3. Open **LLM Vault** on first launch to add your own API key (e.g. Gemini, OpenAI, Groq, Anthropic) or connect a local **Ollama** / **LM Studio** model.

## Local-First Storage & Security
- **Embedded SQLite Database**: All chats, messages, profiles, tasks, memories, and document metadata are stored locally in `%APPDATA%\JerryStudio\jerry-data\jerry.db` (no hosted database required).
- **OS-Level Secret Encryption**: API keys, MCP OAuth tokens, and custom MCP credentials are encrypted at rest via Windows DPAPI (`Electron safeStorage`) inside your local SQLite database.
- **Zero Pre-Bundled Keys**: Installers never include developer API keys or `.env` files — every user brings and controls their own keys locally.

## Key Capabilities
- **Token-Saver Engine**: Prompt cache (`0` tokens on repeat queries), lazy MCP schema pruning, smart tier routing, rolling history compaction, and selective memory recall.
- **Connectors & Custom MCP**: Gmail, Google Calendar, Google Drive, Google Docs, Google Sheets, Notion, Built-in Web Search, Tavily Research MCP, plus Custom MCP URL setup with OAuth PKCE redirect, Bearer Token, or custom headers.
- **Background Scheduler & Tray**: Runs recurring cron, interval, and one-time tasks continuously even when closed to the Windows system tray.
- **Command Studio & Documents**: Full Markdown rendering, multi-chat context switching, generated `.docx` & `.xlsx` Documents library, Appearance modes (**Light**, **Dark**, **System Default**), and password-optional Local Workspace Profiles.

## Development & Building from Source
```bash
cp .env.example .env.local
# Optional for local dev: add GEMINI_API_KEY and Google OAuth credentials in .env.local
npm install

# Run Jerry Desktop in dev/local mode
npm run desktop

# Build Windows NSIS installer (.exe) into release/
npm run desktop:installer
```
