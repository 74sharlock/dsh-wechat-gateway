/**
 * 微信语音：SILK → 标准 WAV）
 *
 * 背景：
 *   微信语音是 SILK v3，常规音频库解不了。上游 SDK 的转码入口牵连可选宿主包，
 *   本工程不引入，因此直接用同一底层解码库自行封装。
 *
 * 为什么要转成标准 WAV：
 *   宿主内置的语音转写要求 16kHz 单声道 PCM16、且是带 RIFF 头的完整 WAV，
 *   裸 PCM 读不了。
 *
 * 模型未就绪时立即返回失败会让使用者以为语音丢了，所以先触发准备、
 * 等就绪后再转写。
 */
import { decode } from "silk-wasm";

/** 微信语音常见采样率；DSH 的 ASR 要 16k。 */
export const TARGET_SAMPLE_RATE = 16_000;

/** 等待模型就绪时，超过这么久才回调一次 onLongWait（让上层回「正在听」）。 */
const LONG_WAIT_NOTIFY_MS = 8_000;

/** 等待就绪的轮询间隔。 */
const READY_POLL_INTERVAL_MS = 1_500;

export interface SilkToWavResult {
  ok: boolean;
  wav?: Buffer;
  /** 音频时长（秒） */
  durationSeconds?: number;
  sampleRate?: number;
  pcmBytes?: number;
  error?: string;
}

/**
 * 把 PCM（s16le）封成标准 WAV 容器。
 * @param pcm 裸 PCM 数据（16 bit 小端、单声道）
 * @param sampleRate 采样率
 */
export function pcmToWav(pcm: Uint8Array, sampleRate = TARGET_SAMPLE_RATE): Buffer {
  const channels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // format = PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([header, Buffer.from(pcm)]);
}

/**
 * SILK → 标准 WAV。
 * 永不抛错，失败走返回值（语音链路不该因为解码失败把整条消息处理挂掉）。
 */
export async function silkToWav(
  silk: Uint8Array,
  opts: { sampleRate?: number } = {}
): Promise<SilkToWavResult> {
  const sampleRate = opts.sampleRate ?? TARGET_SAMPLE_RATE;
  if (!silk || silk.byteLength === 0) {
    return { ok: false, error: "语音是 0 字节" };
  }
  try {
    const decoded = await decode(silk as never, sampleRate);
    const pcm = decoded?.data as unknown as Uint8Array | undefined;
    if (!pcm || pcm.byteLength === 0) {
      return { ok: false, error: "SILK 解出来是空 PCM" };
    }
    // ⚠️ silk-wasm 的 duration 单位是毫秒（实测 1.5s 音频返回 1540），不能当秒用
    const pcmSeconds = pcm.byteLength / 2 / sampleRate;
    const reportedMs = Number(decoded?.duration ?? 0);
    const durationSeconds = reportedMs > 0 ? reportedMs / 1000 : pcmSeconds;
    return {
      ok: true,
      wav: pcmToWav(pcm, sampleRate),
      durationSeconds,
      sampleRate,
      pcmBytes: pcm.byteLength,
    };
  } catch (err) {
    return { ok: false, error: `SILK 解码失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

/** 判断一段字节是不是 SILK（微信可能直接给 SILK 也可能是别的容器）。 */
export function looksLikeSilk(buf: Uint8Array): boolean {
  if (buf.byteLength < 10) return false;
  // 常见 SILK 头："#!SILK_V3" 或 "\x02#!SILK_V3"
  const ascii = Buffer.from(buf.subarray(0, 12)).toString("binary");
  return ascii.includes("#!SILK");
}

interface SpeechServiceShape {
  listProviders?: () => Array<{ id: string; name?: string }>;
  snapshot?: () => {
    providers?: Array<{ id: string; preparation?: { phase?: string } }>;
    selection?: { providerId?: string; language?: string };
  };
  prepare?: (id: string) => void;
  resolve?: (request: { audio: Uint8Array; language?: string; providerId?: string }) => unknown;
  transcribe?: (spec: unknown, signal: AbortSignal) => Promise<{
    text?: string;
    audioSeconds?: number;
    inferenceSeconds?: number;
  }>;
}

export interface TranscribeResult {
  ok: boolean;
  text?: string;
  audioSeconds?: number;
  inferenceSeconds?: number;
  error?: string;
  /** true 表示等到超时模型仍未就绪（只有这种情况才需要让用户稍后再发） */
  preparing?: boolean;
  providerId?: string;
  /** 为等模型就绪花了多少毫秒 */
  waitedMs?: number;
}

/** 读一次当前 phase（拿不到就当 ready，避免误判卡住）。 */
function readPhase(stt: SpeechServiceShape, providerId: string | undefined): string | undefined {
  try {
    const snapshot = stt.snapshot?.();
    return snapshot?.providers?.find((p) => p.id === providerId)?.preparation?.phase;
  } catch {
    return undefined;
  }
}

export interface VoiceReadiness {
  /** 服务是否可用（false = 插件没启用，语音根本没法转） */
  available: boolean;
  /** 模型是否已就绪 */
  ready: boolean;
  phase?: string;
  providerId?: string;
  error?: string;
}

/**
 * 只看状态、不做任何动作 —— 用来决定"要不要先让 bot 说一句"。
 * 让 bot 自己开口（比如"正在找听筒"）。
 */
export function checkVoiceReadiness(service: unknown): VoiceReadiness {
  const stt = service as SpeechServiceShape | undefined;
  if (!stt || typeof stt.resolve !== "function" || typeof stt.transcribe !== "function") {
    return { available: false, ready: false, error: "语音转写服务未启用（speechToText）" };
  }
  const registered = (() => {
    try {
      return stt.listProviders?.() ?? [];
    } catch {
      return [];
    }
  })();
  let selected: string | undefined;
  try {
    selected = stt.snapshot?.()?.selection?.providerId;
  } catch {
    selected = undefined;
  }
  const providerId =
    registered.find((p) => p.id === selected)?.id ?? registered[0]?.id;
  const phase = readPhase(stt, providerId);
  return {
    available: true,
    ready: phase === undefined || phase === "ready",
    ...(phase !== undefined ? { phase } : {}),
    ...(providerId ? { providerId } : {}),
  };
}

/**
 * 轮询等待识别器就绪。
 *
 * 说明：`task.settled` 是转写 provider 的内部实现，
 * **不在 SpeechToText 的公开 API 上**（公开面只有 prepare(id): void /
 * cancelPreparation / snapshot / follow）。所以这里用 snapshot 轮询，
 * 效果等价、不依赖内部结构。
 */
async function waitUntilReady(
  stt: SpeechServiceShape,
  providerId: string | undefined,
  timeoutMs: number,
  onLongWait?: (phase: string) => void
): Promise<{ ok: boolean; phase: string; waitedMs: number }> {
  const startedAt = Date.now();
  let notified = false;
  for (;;) {
    const phase = readPhase(stt, providerId) ?? "ready";
    const waitedMs = Date.now() - startedAt;
    if (phase === "ready") return { ok: true, phase, waitedMs };
    if (phase === "cancelled") return { ok: false, phase, waitedMs };
    if (waitedMs >= timeoutMs) return { ok: false, phase, waitedMs };
    if (!notified && waitedMs > LONG_WAIT_NOTIFY_MS) {
      notified = true;
      try {
        onLongWait?.(phase);
      } catch {
        /* 回调失败不影响等待 */
      }
    }
    await new Promise<void>((resolve) => setTimeout(resolve, READY_POLL_INTERVAL_MS));
  }
}

/**
 * 调宿主内置的语音转写能力。
 *
 * 别立刻回"没听成"**。
 * 所以这里：phase≠ready → 触发 prepare → 等就绪（默认最多 3 分钟）→ 再转写。
 * 只有等待超时/真失败才返回 ok:false + preparing。
 */
export async function transcribeWav(
  service: unknown,
  wav: Buffer,
  opts: {
    language?: string;
    timeoutMs?: number;
    providerId?: string;
    /** 等待模型准备就绪的上限（默认 3 分钟） */
    waitForReadyMs?: number;
    /** 等待超过 8 秒时回调一次，给上层机会回一句"正在听" */
    onLongWait?: (phase: string) => void;
  } = {}
): Promise<TranscribeResult> {
  const stt = service as SpeechServiceShape | undefined;
  if (!stt || typeof stt.resolve !== "function" || typeof stt.transcribe !== "function") {
    return { ok: false, error: "语音转写服务未启用（speechToText）" };
  }

  // providerId 以运行时实际注册的为准，不硬编码具体实现
  const registered = (() => {
    try {
      return stt.listProviders?.() ?? [];
    } catch {
      return [];
    }
  })();
  let selected: string | undefined;
  try {
    selected = stt.snapshot?.()?.selection?.providerId;
  } catch {
    selected = undefined;
  }
  const providerId =
    opts.providerId ??
    registered.find((p) => p.id === selected)?.id ??
    registered[0]?.id;

  // 没就绪就触发准备并等它
  let waitedMs = 0;
  const phase = readPhase(stt, providerId);
  if (phase !== undefined && phase !== "ready") {
    try {
      if (providerId && typeof stt.prepare === "function") stt.prepare(providerId);
    } catch {
      /* 触发失败就靠下面的等待/超时兜底 */
    }
    const waited = await waitUntilReady(
      stt,
      providerId,
      opts.waitForReadyMs ?? 180_000,
      opts.onLongWait
    );
    waitedMs = waited.waitedMs;
    if (!waited.ok) {
      const seconds = Math.round(waitedMs / 1000);
      return {
        ok: false,
        preparing: true,
        providerId,
        waitedMs,
        error: `语音模型准备中超时（等了 ${seconds} 秒，状态 ${waited.phase}）`,
      };
    }
  }

  // 就绪 → 真转写
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 120_000);
  try {
    const spec = stt.resolve({
      audio: new Uint8Array(wav),
      language: opts.language ?? "zh",
      ...(providerId ? { providerId } : {}),
    });
    const transcript = await stt.transcribe(spec, controller.signal);
    return {
      ok: true,
      text: String(transcript?.text ?? ""),
      audioSeconds: Number(transcript?.audioSeconds ?? 0),
      inferenceSeconds: Number(transcript?.inferenceSeconds ?? 0),
      providerId,
      waitedMs,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      providerId,
      waitedMs,
      error: /abort/i.test(message) ? "语音转写超时" : `语音转写失败：${message}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
