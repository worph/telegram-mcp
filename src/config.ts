import * as fs from "fs";
import * as path from "path";
import { Config, ConfigSchema, DEFAULT_PORT } from "./types.js";

const CONFIG_PATH = process.env.CONFIG_PATH || path.join(process.cwd(), "config.json");

export const PLACEHOLDER_TOKEN = "000000000:XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";

export function isPlaceholderConfig(config: Config): boolean {
  return config.telegram.botToken === PLACEHOLDER_TOKEN;
}

const DEFAULT_CONFIG: Config = {
  telegram: {
    botToken: "000000000:XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
    mode: "polling",
    accessMode: "private",
    allowedUsers: [],
  },
  target: {
    transport: "http",
    url: `http://localhost:${DEFAULT_PORT}/mcp`,
    tool: "echo",
    params: {
      message: "{{text}}",
      chatId: "{{chatId}}",
      username: "{{username}}",
    },
  },
  chatTargets: [],
  server: {
    port: DEFAULT_PORT,
  },
};

export function loadConfig(): Config {
  if (!fs.existsSync(CONFIG_PATH)) {
    console.log(`Config file not found at ${CONFIG_PATH}, creating default config...`);
    const configDir = path.dirname(CONFIG_PATH);
    if (!fs.existsSync(configDir)) {
      fs.mkdirSync(configDir, { recursive: true });
    }
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2), "utf-8");
    console.log(`Default config created at ${CONFIG_PATH}. Configure via Web UI or edit the file directly.`);
    return DEFAULT_CONFIG;
  }

  const rawContent = fs.readFileSync(CONFIG_PATH, "utf-8");
  let parsed: unknown;

  try {
    parsed = JSON.parse(rawContent);
  } catch (e: unknown) {
    throw new Error(`Invalid JSON in config file: ${e}`);
  }

  const result = ConfigSchema.safeParse(parsed);
  if (!result.success) {
    const errors = result.error.issues.map(
      (e) => `  - ${e.path.join(".")}: ${e.message}`
    ).join("\n");
    throw new Error(`Invalid config:\n${errors}`);
  }

  return result.data;
}

export function saveConfig(config: Config): void {
  const result = ConfigSchema.safeParse(config);
  if (!result.success) {
    const errors = result.error.issues.map(
      (e) => `  - ${e.path.join(".")}: ${e.message}`
    ).join("\n");
    throw new Error(`Invalid config:\n${errors}`);
  }

  fs.writeFileSync(CONFIG_PATH, JSON.stringify(result.data, null, 2), "utf-8");
}

export function validateConfig(config: unknown): { valid: boolean; errors?: string[] } {
  const result = ConfigSchema.safeParse(config);
  if (result.success) {
    return { valid: true };
  }

  const errors = result.error.issues.map(
    (e) => `${e.path.join(".")}: ${e.message}`
  );
  return { valid: false, errors };
}

export function maskToken(token: string): string {
  if (token.length < 10) return "***";
  const parts = token.split(":");
  if (parts.length === 2) {
    return `${parts[0]}:${"*".repeat(Math.min(parts[1].length, 10))}`;
  }
  return `${token.substring(0, 5)}${"*".repeat(10)}`;
}

// authTokens are replaced by an opaque reference to where they live in the
// current config, so the UI can round-trip them without ever seeing them.
const MASKED_AUTH_RE = /^\*\*\*masked:(target|chatTargets\.(\d+))\*\*\*$/;

function maskAuthToken<T extends { authToken?: string }>(t: T, ref: string): T {
  return t.authToken ? { ...t, authToken: `***masked:${ref}***` } : t;
}

export function getMaskedConfig(config: Config): Config {
  return {
    ...config,
    telegram: {
      ...config.telegram,
      botToken: maskToken(config.telegram.botToken),
    },
    target: maskAuthToken(config.target, "target"),
    chatTargets: (config.chatTargets || []).map((t, i) => maskAuthToken(t, `chatTargets.${i}`)),
  };
}

function isSameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

// Replace masked authToken references in an incoming config with the real
// values from the current config. References that cannot be resolved are
// dropped, and so are those on a target whose URL has a different origin than
// the referenced one: restoring them would send the secret to another server.
export function restoreMaskedAuthTokens(newConfig: Config, currentConfig: Config): void {
  const resolve = (value: string, url: string): string | undefined => {
    const m = MASKED_AUTH_RE.exec(value);
    if (!m) return value;
    const source = m[1] === "target" ? currentConfig.target : currentConfig.chatTargets?.[Number(m[2])];
    return source && isSameOrigin(url, source.url) ? source.authToken : undefined;
  };
  const targets: Array<{ url: string; authToken?: string }> = [];
  if (newConfig?.target) targets.push(newConfig.target);
  if (Array.isArray(newConfig?.chatTargets)) targets.push(...newConfig.chatTargets);
  for (const t of targets) {
    if (t && typeof t.authToken === "string") {
      const real = resolve(t.authToken, t.url);
      if (real === undefined) delete t.authToken;
      else t.authToken = real;
    }
  }
}
