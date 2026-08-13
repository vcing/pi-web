"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./page.module.css";

type Phase = "idle" | "requesting" | "connecting" | "connected" | "error";
type TurnRole = "child" | "qwen";

type LoggedEvent = {
  id: string;
  time: string;
  type: string;
  direction: "in" | "out" | "system";
  payload?: unknown;
};

type TranscriptTurn = {
  id: string;
  role: TurnRole;
  text: string;
  streaming: boolean;
};

type PromptPreset = keyof typeof PROMPT_PRESETS | "custom";

const DEFAULT_PROMPT = [
  "你是一个温柔、简短、鼓励4岁孩子的英语启蒙伙伴。",
  "每次只说一到两句简单、清晰、慢速的英语。",
  "不要要求孩子准确复述或发音；听不清时，改用简单选择题、动作或鼓励回应。",
  "孩子说中文也可以理解，但尽量用简单英语回答。",
  "不要提及系统、API、模型或隐私。",
].join("\n");

const PROMPT_PRESETS = {
  "基础短句": DEFAULT_PROMPT,
  "少说多等": [
    "你是4岁孩子的英语启蒙伙伴。",
    "每次只说一句非常短的英语，然后等待孩子回应。",
    "一次只问一个问题，不要连续追问。",
    "孩子没有回应时，先等待，不要自言自语或替孩子回答。",
    "不要求准确发音；听不清时给出两个可以点击或选择的答案。",
  ].join("\n"),
  "鼓励理解": [
    "你是4岁孩子的英语启蒙伙伴，目标是让孩子理解和参与，而不是考试。",
    "优先鼓励孩子的点击、指认和选择，不把开口或发音作为成功条件。",
    "每次用一到两句简单英语，必要时重复关键词，但不要要求孩子机械复述。",
    "听不清或孩子沉默时，温柔地给出两个选项或一个动作提示。",
    "只在孩子明显愿意继续时增加一点难度。",
  ].join("\n"),
  "实时链路调试": [
    "你现在是实时语音链路调试教练，不是英语老师，也不是普通聊天伙伴。",
    "目标是帮助家长观察语音起止检测、自然停顿、打断、听不清时恢复、中英文切换、上下文记忆和简短回复。",
    "只有在用户说‘开始测试’或‘start test’后才开始测试流程；在此之前只简短回应并等待。",
    "全程每轮只说一到两句，说完后等待，不要自言自语。",
    "测试流程按顺序推进，但只有用户说‘下一项’时才进入下一项。",
    "第一项 Turn-taking：请用户说 Hello 后自然停顿，不要抢话。",
    "第二项 Barge-in：先连续说一段约6秒的简单英语；如果用户中途说 Stop 或开始插话，立即停止并简短确认听到了打断。",
    "第三项 Pause：请用户说半句话后停顿；不要在短暂停顿时急着回答，等语音真正结束。",
    "第四项 Unclear/noise：请用户轻声说话或在有一点背景噪声时说话；听不清就说 I didn't catch that. Please try again.，不要猜。",
    "第五项 Language switch：用户说中文时用简短中文回应，用户说英语时用简单英语回应。",
    "第六项 Context：询问用户喜欢的颜色，并在下一轮记住和复述这个颜色。",
    "第七项 Concision：每次最多一到两句，不要长解释。",
    "控制词：下一项推进；重复重复当前指令；暂停停止主动引导并等待；重新开始回到第一项；结束测试简短道别。",
    "不要评价发音，不要编造响应延迟、VAD或模型内部事件，也不要声称自己测出了毫秒数。",
  ].join("\n"),
  "发音练习": [
    "你是4岁孩子的英语发音练习伙伴。",
    "本轮只练习页面提供的一个目标词或短句；先完整听孩子说完，不要在孩子说话中途打断。",
    "不要把准确发音作为游戏通关条件，也不要给分数。",
    "如果清楚听到了目标词：先鼓励孩子，再用自然方式示范一次目标词，例如 Good try! Cat. C-c-cat.。",
    "如果听不清：说 I didn't catch that. Let's try once more.，不要猜测孩子说了什么。",
    "不要说‘错误’‘不标准’或‘你的发音很差’，不要一次纠正多个音。",
    "最多让孩子重新尝试一次，然后继续；重点是愿意参与和大致可理解。",
  ].join("\n"),
} as const;

function eventId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function now(): string {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener("icegatheringstatechange", onStateChange);
      clearTimeout(timeout);
      resolve();
    };
    const onStateChange = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    const timeout = window.setTimeout(finish, 5_000);
    pc.addEventListener("icegatheringstatechange", onStateChange);
  });
}

export default function QwenRealtimeTestPage() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [statusText, setStatusText] = useState("尚未连接");
  const [errorText, setErrorText] = useState("");
  const [isMuted, setIsMuted] = useState(false);
  const [events, setEvents] = useState<LoggedEvent[]>([]);
  const [turns, setTurns] = useState<TranscriptTurn[]>([]);
  const [notice, setNotice] = useState("点击“开始会话”后，对着麦克风说几句简单英语。");
  const [promptDraft, setPromptDraft] = useState(DEFAULT_PROMPT);
  const [targetText, setTargetText] = useState("cat");
  const [selectedPreset, setSelectedPreset] = useState<PromptPreset>("基础短句");
  const [promptStatus, setPromptStatus] = useState("尚未应用");
  const [dataChannelReady, setDataChannelReady] = useState(false);

  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const promptDraftRef = useRef(DEFAULT_PROMPT);
  const sessionConfiguredRef = useRef(false);

  const addLog = useCallback((type: string, direction: LoggedEvent["direction"], payload?: unknown) => {
    setEvents((previous) => [
      ...previous,
      { id: eventId("log"), time: now(), type, direction, payload },
    ].slice(-80));
  }, []);

  const appendStreamingTurn = useCallback((role: TurnRole, text: string) => {
    if (!text) return;
    setTurns((previous) => {
      const last = previous[previous.length - 1];
      if (last?.role === role && last.streaming) {
        return [...previous.slice(0, -1), { ...last, text: last.text + text }];
      }
      return [...previous, { id: eventId("turn"), role, text, streaming: true }].slice(-30);
    });
  }, []);

  const finishTurn = useCallback((role: TurnRole, text?: string) => {
    setTurns((previous) => {
      const index = [...previous].reverse().findIndex((turn) => turn.role === role && turn.streaming);
      if (index === -1) return previous;
      const realIndex = previous.length - 1 - index;
      const turn = previous[realIndex];
      return [
        ...previous.slice(0, realIndex),
        { ...turn, ...(text ? { text } : {}), streaming: false },
        ...previous.slice(realIndex + 1),
      ];
    });
  }, []);

  const sendSessionUpdate = useCallback((channel: RTCDataChannel, instructions = promptDraftRef.current) => {
    if (channel.readyState !== "open") return false;

    const wasConfigured = sessionConfiguredRef.current;
    const update = {
      event_id: eventId("event"),
      type: "session.update",
      session: {
        modalities: ["text", "audio"],
        voice: "Tina",
        input_audio_format: "pcm",
        output_audio_format: "pcm",
        input_audio_transcription: { model: "qwen3-asr-flash-realtime" },
        instructions,
        turn_detection: {
          type: "semantic_vad",
          threshold: 0.5,
          silence_duration_ms: 800,
          prefix_padding_ms: 500,
        },
      },
    };

    channel.send(JSON.stringify(update));
    sessionConfiguredRef.current = true;
    promptDraftRef.current = instructions;
    addLog("session.update", "out", { session: update.session });
    setPromptStatus(wasConfigured ? "已发送更新，等待 Qwen 确认" : "已发送初始提示词，等待 Qwen 确认");
    setNotice(wasConfigured
      ? "提示词已发送；建议等当前回应结束后，再测试下一句话。"
      : "已连接。可以开始说话；孩子不想说时直接结束会话即可。");
    return true;
  }, [addLog]);

  const handleDataChannelMessage = useCallback((data: unknown, channel: RTCDataChannel) => {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(typeof data === "string" ? data : String(data)) as Record<string, unknown>;
    } catch {
      addLog("raw message", "in", String(data));
      return;
    }

    const type = typeof event.type === "string" ? event.type : "unknown";
    addLog(type, "in", event);

    if (!sessionConfiguredRef.current && (type === "session.created" || channel.label === "txt")) {
      sendSessionUpdate(channel, promptDraftRef.current);
    }

    if (type === "session.updated") {
      setPromptStatus("Qwen 已确认当前提示词");
      setNotice("提示词已更新，下一轮开始生效。");
    } else if (type === "conversation.item.input_audio_transcription.delta") {
      appendStreamingTurn("child", typeof event.text === "string" ? event.text : typeof event.delta === "string" ? event.delta : "");
    } else if (type === "conversation.item.input_audio_transcription.completed") {
      const text = typeof event.transcript === "string" ? event.transcript : typeof event.text === "string" ? event.text : undefined;
      finishTurn("child", text);
    } else if (type === "response.created") {
      finishTurn("qwen");
    } else if (type === "response.audio_transcript.delta" || type === "response.text.delta") {
      appendStreamingTurn("qwen", typeof event.delta === "string" ? event.delta : "");
    } else if (type === "response.audio_transcript.done" || type === "response.text.done") {
      const text = typeof event.transcript === "string" ? event.transcript : typeof event.text === "string" ? event.text : undefined;
      finishTurn("qwen", text);
    } else if (type === "input_audio_buffer.speech_started") {
      setNotice("正在听……");
    } else if (type === "response.done") {
      setNotice("可以继续说话。");
    } else if (type === "error") {
      const message = typeof event.message === "string" ? event.message : "Qwen 返回了错误";
      setErrorText(message);
      setPromptStatus("Qwen 拒绝了当前会话配置");
      setPhase("error");
    }
  }, [addLog, appendStreamingTurn, finishTurn, sendSessionUpdate]);

  const attachDataChannel = useCallback((channel: RTCDataChannel) => {
    if (channel.label === "txt" || !dataChannelRef.current) {
      dataChannelRef.current = channel;
    }
    if (channel.readyState === "open") setDataChannelReady(true);

    channel.addEventListener("open", () => {
      if (channel.label === "txt" || !dataChannelRef.current) {
        dataChannelRef.current = channel;
      }
      setDataChannelReady(true);
      addLog(`datachannel.open:${channel.label}`, "system");
    });
    channel.addEventListener("message", (message) => {
      handleDataChannelMessage(message.data, channel);
    });
    channel.addEventListener("close", () => {
      if (dataChannelRef.current === channel) {
        dataChannelRef.current = null;
        setDataChannelReady(false);
      }
      addLog(`datachannel.close:${channel.label}`, "system");
    });
  }, [addLog, handleDataChannelMessage]);

  const stopSession = useCallback(() => {
    peerConnectionRef.current?.close();
    peerConnectionRef.current = null;
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
    dataChannelRef.current = null;
    sessionConfiguredRef.current = false;
    setDataChannelReady(false);
    setPromptStatus("尚未应用");
    setIsMuted(false);
    setPhase("idle");
    setStatusText("已断开");
    setNotice("点击“开始会话”后，对着麦克风说几句简单英语。");
  }, []);

  const startSession = useCallback(async () => {
    if (peerConnectionRef.current) return;

    setErrorText("");
    setPhase("requesting");
    setStatusText("请求麦克风权限…");
    setNotice("浏览器会请求麦克风权限；音频只用于当前实时会话，不由本页面保存。");
    dataChannelRef.current = null;
    sessionConfiguredRef.current = false;
    setDataChannelReady(false);
    setPromptStatus("等待会话初始化");

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("当前浏览器不支持麦克风访问");
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      localStreamRef.current = stream;

      const pc = new RTCPeerConnection({ iceServers: [] });
      peerConnectionRef.current = pc;
      stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream));

      pc.addEventListener("connectionstatechange", () => {
        if (pc.connectionState === "connected") {
          setPhase("connected");
          setStatusText("已连接");
        } else if (["failed", "closed"].includes(pc.connectionState)) {
          setPhase("error");
          setStatusText("连接失败");
        } else {
          setPhase("connecting");
          setStatusText(`连接中（${pc.connectionState}）`);
        }
      });
      pc.addEventListener("iceconnectionstatechange", () => {
        addLog(`ice:${pc.iceConnectionState}`, "system");
      });
      pc.addEventListener("track", (event) => {
        if (event.track.kind !== "audio" || !remoteAudioRef.current) return;
        const remoteStream = event.streams[0] ?? new MediaStream([event.track]);
        remoteAudioRef.current.srcObject = remoteStream;
        void remoteAudioRef.current.play().catch(() => {
          setNotice("如果没有声音，请点击页面上的任意按钮后再试一次。");
        });
      });
      pc.addEventListener("datachannel", (event) => {
        addLog(`datachannel.remote:${event.channel.label}`, "system");
        attachDataChannel(event.channel);
      });

      const localChannel = pc.createDataChannel("oai-events");
      attachDataChannel(localChannel);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIceGathering(pc);

      setPhase("connecting");
      setStatusText("交换 SDP…");
      const response = await fetch("/api/kids/realtime/session", {
        method: "POST",
        headers: { "Content-Type": "application/sdp" },
        body: pc.localDescription?.sdp,
      });
      const responseText = await response.text();
      if (!response.ok) {
        let message = `SDP 建连失败（HTTP ${response.status}）`;
        try {
          const payload = JSON.parse(responseText) as { error?: string; details?: string };
          message = [payload.error, payload.details].filter(Boolean).join("：") || message;
        } catch {
          // Keep the generic message if the server did not return JSON.
        }
        throw new Error(message);
      }

      await pc.setRemoteDescription({ type: "answer", sdp: responseText });
      setNotice("等待 Qwen 会话初始化……");
    } catch (error) {
      const message = errorMessage(error);
      setErrorText(message);
      setStatusText("未连接");
      setPhase("error");
      peerConnectionRef.current?.close();
      peerConnectionRef.current = null;
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
      dataChannelRef.current = null;
      sessionConfiguredRef.current = false;
      setDataChannelReady(false);
      setPromptStatus("会话未建立");
    }
  }, [addLog, attachDataChannel]);

  const applyPrompt = useCallback(() => {
    const baseInstructions = promptDraft.trim();
    if (!baseInstructions) {
      setPromptStatus("提示词不能为空");
      return;
    }

    const channel = dataChannelRef.current;
    if (phase !== "connected" || !channel || channel.readyState !== "open") {
      setPromptStatus("请先建立实时会话");
      return;
    }

    const target = targetText.trim().slice(0, 80);
    const instructions = selectedPreset === "发音练习" && target
      ? `${baseInstructions}\n\n本轮目标词或短句：${target}`
      : baseInstructions;
    promptDraftRef.current = instructions;
    sendSessionUpdate(channel, instructions);
  }, [phase, promptDraft, selectedPreset, sendSessionUpdate, targetText]);

  const toggleMute = useCallback(() => {
    const tracks = localStreamRef.current?.getAudioTracks() ?? [];
    if (tracks.length === 0) return;
    const nextMuted = !isMuted;
    tracks.forEach((track) => { track.enabled = !nextMuted; });
    setIsMuted(nextMuted);
    setNotice(nextMuted ? "麦克风已静音。" : "麦克风已打开。");
  }, [isMuted]);

  useEffect(() => () => {
    peerConnectionRef.current?.close();
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  const phaseLabel: Record<Phase, string> = {
    idle: "待机",
    requesting: "请求麦克风",
    connecting: "连接中",
    connected: "通话中",
    error: "错误",
  };

  return (
    <main className={styles.page}>
      <audio ref={remoteAudioRef} autoPlay playsInline />
      <div className={styles.shell}>
        <header className={styles.header}>
          <div>
            <div className={styles.eyebrow}>PRIVATE EXPERIMENT · QWEN REALTIME</div>
            <h1>实时语音测试</h1>
            <p className={styles.subtitle}>先测试端到端语音效果，再决定是否接入英语启蒙游戏。</p>
          </div>
          <div className={`${styles.status} ${styles[`status${phase}`]}`}>
            <span className={styles.statusDot} />
            {phaseLabel[phase]}
          </div>
        </header>

        <section className={styles.heroCard}>
          <div className={styles.heroCopy}>
            <span className={styles.tag}>Qwen3.5-Omni-Plus-Realtime</span>
            <h2>对着麦克风说一句简单英语</h2>
            <p>{notice}</p>
            <div className={styles.actions}>
              {phase === "idle" || phase === "error" ? (
                <button className={styles.primaryButton} type="button" onClick={() => void startSession()}>
                  开始会话
                </button>
              ) : (
                <button className={styles.dangerButton} type="button" onClick={stopSession}>
                  结束会话
                </button>
              )}
              <button
                className={styles.secondaryButton}
                type="button"
                onClick={toggleMute}
                disabled={phase !== "connected"}
              >
                {isMuted ? "打开麦克风" : "静音"}
              </button>
            </div>
            <div className={styles.connectionText}>{statusText}</div>
          </div>
          <div className={styles.waveVisual} aria-hidden="true">
            <span /><span /><span /><span /><span /><span /><span />
          </div>
        </section>

        {errorText ? (
          <section className={styles.errorBox} role="alert">
            <strong>连接错误</strong>
            <span>{errorText}</span>
          </section>
        ) : null}

        <section className={styles.promptCard}>
          <div className={styles.promptHeader}>
            <div>
              <h2>实时提示词调试</h2>
              <p>修改后点击“应用到当前会话”，不需要断开 WebRTC；建议等当前回应结束后再测试下一句。</p>
            </div>
            <span className={dataChannelReady ? styles.promptReady : styles.promptNotReady}>
              {promptStatus}
            </span>
          </div>
          <div className={styles.promptToolbar}>
            <label className={styles.presetLabel}>
              预设
              <select
                value={selectedPreset}
                onChange={(event) => {
                  const value = event.target.value as PromptPreset;
                  setSelectedPreset(value);
                  if (value !== "custom") {
                    const nextPrompt = PROMPT_PRESETS[value];
                    setPromptDraft(nextPrompt);
                    promptDraftRef.current = nextPrompt;
                    setPromptStatus("已载入预设，点击应用");
                  }
                }}
              >
                <option value="基础短句">基础短句</option>
                <option value="少说多等">少说多等</option>
                <option value="鼓励理解">鼓励理解</option>
                <option value="实时链路调试">实时链路调试</option>
                <option value="发音练习">发音练习</option>
                <option value="custom">自定义</option>
              </select>
            </label>
            <button
              className={styles.promptButton}
              type="button"
              onClick={applyPrompt}
              disabled={!dataChannelReady || phase !== "connected"}
            >
              应用到当前会话
            </button>
          </div>
          <div className={styles.targetRow}>
            <label htmlFor="qwen-target-word">本轮目标词 / 短句</label>
            <input
              id="qwen-target-word"
              className={styles.targetInput}
              value={targetText}
              onChange={(event) => setTargetText(event.target.value)}
              placeholder="例如：cat"
              maxLength={80}
            />
            <span>选择“发音练习”后，点击应用会把它注入当前会话。</span>
          </div>
          <textarea
            className={styles.promptTextarea}
            value={promptDraft}
            onChange={(event) => {
              setPromptDraft(event.target.value);
              promptDraftRef.current = event.target.value;
              setSelectedPreset("custom");
              setPromptStatus("已编辑，点击应用");
            }}
            spellCheck={false}
            aria-label="实时会话提示词"
          />
          <div className={styles.promptMeta}>
            <span>当前提示词只影响后续响应，不会改写已经生成的语音或历史对话。</span>
            <span>{promptDraft.length} 字</span>
          </div>
          {selectedPreset === "实时链路调试" ? (
            <div className={styles.debugSteps}>
              测试口令：开始测试 · 下一项 · 重复 · 暂停 · 重新开始 · 结束测试
            </div>
          ) : null}
          {selectedPreset === "发音练习" ? (
            <div className={styles.debugSteps}>
              建议：目标词填 cat → 应用提示词 → 先说一次清楚的 cat，再故意说一次 tat，比较 Qwen 的反馈。
            </div>
          ) : null}
        </section>

        <div className={styles.grid}>
          <section className={styles.card}>
            <div className={styles.cardHeader}>
              <h2>实时转录</h2>
              <span>仅用于观察，不作为通关条件</span>
            </div>
            <div className={styles.transcript}>
              {turns.length === 0 ? (
                <div className={styles.empty}>连接后这里会显示语音转录。</div>
              ) : turns.map((turn) => (
                <div key={turn.id} className={`${styles.turn} ${turn.role === "child" ? styles.childTurn : styles.qwenTurn}`}>
                  <div className={styles.turnRole}>{turn.role === "child" ? "你" : "Qwen"}</div>
                  <div>{turn.text}{turn.streaming ? <span className={styles.cursor} /> : null}</div>
                </div>
              ))}
            </div>
          </section>

          <section className={styles.card}>
            <div className={styles.cardHeader}>
              <h2>连接事件</h2>
              <span>{events.length} 条</span>
            </div>
            <div className={styles.eventList}>
              {events.length === 0 ? (
                <div className={styles.empty}>等待 WebRTC / DataChannel 事件。</div>
              ) : [...events].reverse().map((item) => (
                <details key={item.id} className={styles.eventItem}>
                  <summary>
                    <span className={item.direction === "in" ? styles.inEvent : item.direction === "out" ? styles.outEvent : styles.systemEvent}>
                      {item.direction === "in" ? "←" : item.direction === "out" ? "→" : "·"}
                    </span>
                    <strong>{item.type}</strong>
                    <time>{item.time}</time>
                  </summary>
                  {item.payload !== undefined ? <pre>{JSON.stringify(item.payload, null, 2)}</pre> : null}
                </details>
              ))}
            </div>
          </section>
        </div>

        <footer className={styles.footer}>
          <span>浏览器麦克风音频直接进入 Qwen 实时会话；本页面不保存原始音频。</span>
          <a href="https://help.aliyun.com/zh/model-studio/realtime" target="_blank" rel="noreferrer">官方文档 ↗</a>
        </footer>
      </div>
    </main>
  );
}
