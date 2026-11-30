const pendingStatuses = new Set(['running', 'queued', 'preparing']);
const keepAliveMs = 12_000;
const idleMs = 28_000;
const vendor = '/vendor/elevenlabs/';

const controls = {
  idle: ['mic', 'Start voice mode'],
  opening: ['close', 'Cancel voice mode'],
  listening: ['mic', 'End voice mode'],
  working: ['close', 'End voice mode'],
  reply: ['close', 'Cancel spoken reply'],
  speaking: ['stop', 'Stop speaking and end voice mode'],
};

function initialError(error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
    return 'Microphone access was blocked. Allow it in your browser settings and try again.';
  }
  if (error?.name === 'NotFoundError') return 'Connect a microphone and try again.';
  return error?.name === 'VoiceRequestError' ? error.message : 'Could not start voice mode. Check your microphone and try again.';
}

export function createStudioVoice({ button, status, sendTranscript, canStart }) {
  let stage = 'idle';
  let generation = 0;
  let conversation;
  let sessionToken;
  let activeRun;
  let previousRun;
  let latestRun;
  let pendingRequest;
  let idleTimer;
  let keepAlive;
  let replyTimer;

  function present(next, message = '', tone = '') {
    stage = next;
    const [icon, label] = controls[next];
    button.dataset.icon = icon;
    button.dataset.voiceState = next;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(next !== 'idle'));
    status.dataset.tone = tone;
    status.textContent = message;
    status.hidden = !message;
  }

  const alive = ticket => ticket === generation && stage !== 'idle';

  function endConversation(session) {
    if (!session) return;
    session.setMicMuted?.(true);
    void session.endSession().catch(() => {});
  }

  function reset(message = '', tone = '') {
    generation++;
    pendingRequest?.abort();
    pendingRequest = undefined;
    clearTimeout(idleTimer);
    clearInterval(keepAlive);
    clearTimeout(replyTimer);
    endConversation(conversation);
    conversation = sessionToken = activeRun = previousRun = undefined;
    present('idle', message, tone);
  }

  function refreshIdleTimer() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => reset('Voice paused. Tap the microphone to speak again.'), idleMs);
  }

  function listen() {
    conversation.setMicMuted(false);
    present('listening', 'Listening…');
    refreshIdleTimer();
  }

  async function requestVoice(path, body) {
    const controller = new AbortController();
    pendingRequest = controller;
    const deadline = setTimeout(() => controller.abort(), 24_000);
    try {
      const response = await fetch('/api/studio/voice/' + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (response.ok && data) return data;
      throw new Error(response.status === 401 ? 'Unlock Studio again to continue using voice.' :
        typeof data?.error === 'string' ? data.error : 'Voice could not connect. Try again.');
    } catch (error) {
      const message = controller.signal.aborted ? 'The voice request timed out. Try again.' :
        error instanceof TypeError ? 'Voice could not reach Studio. Check your connection and try again.' : error.message;
      throw Object.assign(new Error(message), { name: 'VoiceRequestError' });
    } finally {
      clearTimeout(deadline);
      if (pendingRequest === controller) pendingRequest = undefined;
    }
  }

  async function submitSpeech(text, ticket) {
    if (!alive(ticket) || stage !== 'listening' || typeof text !== 'string') return;
    const transcript = text.trim();
    if (!transcript || transcript.startsWith('AXIS_REPLY:')) return;
    clearTimeout(idleTimer);
    conversation.setMicMuted(true);
    present('working', 'Starting your spoken request…');
    try {
      const runId = await sendTranscript(transcript, previousRun);
      if (!alive(ticket)) return;
      if (!runId) return reset();
      activeRun = runId;
      present('working', 'Axis is working. Voice will reply when it finishes.');
      updateRun(latestRun);
    } catch {
      if (alive(ticket)) reset('Could not start the spoken request. Your transcript is in the composer.', 'error');
    }
  }

  async function speak(runId, ticket) {
    present('reply', 'Preparing the spoken reply…');
    try {
      const { message } = await requestVoice('reply', { runId, sessionToken });
      if (!alive(ticket)) return;
      if (typeof message !== 'string' || !message.startsWith('AXIS_REPLY:')) throw new Error();
      replyTimer = setTimeout(() => reset('Voice did not finish the reply. Open the output to read it.', 'error'), 35_000);
      conversation.sendUserMessage(message);
    } catch (error) {
      if (alive(ticket)) reset(error.message || 'Could not play this reply. Open the output to read it.', 'error');
    }
  }

  function updateRun(detail) {
    if (!detail?.id) return;
    latestRun = detail;
    if (detail.id !== activeRun || stage !== 'working' || pendingStatuses.has(detail.status)) return;
    activeRun = undefined;
    if (detail.status === 'completed') {
      previousRun = detail.id;
      void speak(detail.id, generation);
    } else {
      reset('The run ended before the agent could reply. Open its activity for details.', 'error');
    }
  }

  async function openVoice(sdk, ticket) {
    try {
      const { signedUrl, sessionToken: token } = await requestVoice('session', {});
      if (!alive(ticket)) return;
      if (typeof signedUrl !== 'string' || !signedUrl.startsWith('wss://') || typeof token !== 'string') throw new Error();
      sessionToken = token;
      const started = await sdk.startSession({
        signedUrl,
        connectionType: 'websocket',
        customLlmExtraBody: { axis_voice_session: sessionToken },
        workletPaths: { rawAudioProcessor: vendor + 'raw-audio-processor.js', audioConcatProcessor: vendor + 'audio-concat-processor.js' },
        libsampleratePath: vendor + 'libsamplerate.js',
        useWakeLock: false,
        onMessage: ({ role, message }) => { if (role === 'user') void submitSpeech(message, ticket); },
        onModeChange: ({ mode }) => {
          if (!alive(ticket)) return;
          if (mode === 'speaking' && stage === 'reply') {
            clearTimeout(replyTimer);
            present('speaking', 'Axis is speaking.');
          } else if (mode === 'listening' && stage === 'speaking') listen();
        },
        onVadScore: ({ vadScore }) => {
          if (alive(ticket) && stage === 'listening' && vadScore >= .55) refreshIdleTimer();
        },
        onDisconnect: () => {
          if (alive(ticket)) reset('Voice disconnected. Tap the microphone to reconnect.', 'error');
        },
        onError: () => {
          if (alive(ticket)) reset('Voice was interrupted. Tap the microphone to try again.', 'error');
        },
      });
      if (!alive(ticket)) return endConversation(started);
      conversation = started;
      keepAlive = setInterval(() => {
        if (stage === 'working' || stage === 'listening') conversation.sendUserActivity();
      }, keepAliveMs);
      listen();
    } catch (error) {
      if (alive(ticket)) reset(initialError(error), 'error');
    }
  }

  button.addEventListener('click', () => {
    if (stage !== 'idle') return reset();
    const reason = canStart();
    if (reason) return present('idle', reason, 'error');
    const sdk = globalThis.ElevenLabsClient?.Conversation;
    if (!sdk || !navigator.mediaDevices?.getUserMedia || !globalThis.AudioWorkletNode) {
      return present('idle', 'Voice needs a browser with microphone access and Web Audio. You can still type your request.', 'error');
    }
    const ticket = ++generation;
    present('opening', 'Connecting your microphone…');
    void openVoice(sdk, ticket);
  });

  window.addEventListener('axis:run-updated', ({ detail }) => updateRun(detail));
  window.addEventListener('pagehide', () => reset());
  document.addEventListener('visibilitychange', () => { if (document.hidden && stage !== 'idle') reset(); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && stage !== 'idle') {
      event.preventDefault();
      event.stopPropagation();
      reset();
    }
  }, { capture: true });
  present('idle');
  button.disabled = false;
  return { reset };
}
