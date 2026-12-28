import { CommandExitError, Sandbox } from "@e2b/code-interpreter";
import { env } from "../env.js";

const EXECUTION_TIMEOUT = 15_000;
// Enough for a whole article, about 4k tokens
export const MAX_OUTPUT_CHARS = 16_000;

export interface CodeResult {
  success: boolean;
  /** The sandbox itself failed, so there is no result. Not set for errors in the code. */
  sandboxFailed?: boolean;
  stdout: string;
  stderr: string;
  error?: string;
  durationMs: number;
}

export function isCodeExecutionEnabled(): boolean {
  return Boolean(env.e2bApiKey);
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + `\n...(truncated, ${text.length - max} chars omitted)`;
}

export async function executeCode(
  language: "python" | "javascript" | "bash",
  code: string
): Promise<CodeResult> {
  const startTime = Date.now();
  let sbx: Sandbox | undefined;
  try {
    sbx = await Sandbox.create({ apiKey: env.e2bApiKey! });
    if (language === "bash") {
      const result = await sbx.commands.run(code, { timeoutMs: EXECUTION_TIMEOUT });
      return {
        success: result.exitCode === 0,
        stdout: truncate(result.stdout, MAX_OUTPUT_CHARS),
        stderr: truncate(result.stderr, MAX_OUTPUT_CHARS),
        error: result.exitCode !== 0 ? `Exit code ${result.exitCode}` : undefined,
        durationMs: Date.now() - startTime,
      };
    }

    const execution = await sbx.runCode(code, {
      language,
      timeoutMs: EXECUTION_TIMEOUT,
    });

    const stdout = execution.logs.stdout.join("\n");
    const stderr = execution.logs.stderr.join("\n");
    const resultText = execution.results.map((r) => r.text).filter(Boolean).join("\n");
    const combinedStdout = [stdout, resultText].filter(Boolean).join("\n");

    return {
      success: !execution.error,
      stdout: truncate(combinedStdout, MAX_OUTPUT_CHARS),
      stderr: truncate(stderr, MAX_OUTPUT_CHARS),
      error: execution.error
        ? `${execution.error.name}: ${execution.error.value}`
        : undefined,
      durationMs: Date.now() - startTime,
    };
  } catch (err) {
    // The SDK throws when a bash command exits with an error, but its output is still useful
    if (err instanceof CommandExitError) {
      return {
        success: false,
        stdout: truncate(err.stdout ?? "", MAX_OUTPUT_CHARS),
        stderr: truncate(err.stderr ?? "", MAX_OUTPUT_CHARS),
        error: `Exit code ${err.exitCode}`,
        durationMs: Date.now() - startTime,
      };
    }
    return {
      success: false,
      sandboxFailed: true,
      stdout: "",
      stderr: "",
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - startTime,
    };
  } finally {
    await sbx?.kill().catch(() => {});
  }
}

export function formatCodeResult(
  language: string,
  code: string,
  result: CodeResult
): string {
  // Sent without the code, and spelled out: the model has passed off guesses as real output before
  if (result.sandboxFailed) {
    return `The code sandbox failed, so there is NO result (${language}). Error: ${result.error}\n` +
      "This is a problem with the sandbox, not with the code or its output size. " +
      "Tell the user that running it failed. Do NOT state or guess any output as if it ran.";
  }
  const parts = [
    `Code executed (${language}):`,
    "```" + language,
    code,
    "```",
    "",
    result.success ? "Execution succeeded." : "Execution failed.",
  ];

  if (result.stdout) {
    parts.push("", "stdout:", "```", result.stdout, "```");
  }
  if (result.stderr) {
    parts.push("", "stderr:", "```", result.stderr, "```");
  }
  if (result.error) {
    parts.push("", "Error: " + result.error);
  }
  // The model has described the "consensus" of articles that all failed to load
  if (/https?:\/\//.test(code)) {
    parts.push("", "If a page failed to load above, you have NOT read it. Do NOT say or imply what it says. Only fetch links that a search or a user gave you: article links you guess don't exist. Try another real source, or tell the user you couldn't read it.");
  }

  return parts.join("\n");
}
