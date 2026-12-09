/**
 * CreatureSound - Web Audio API 程序化生物音效引擎
 * 為垃圾碎屑異生體提供純即時合成音效（無外部音檔依賴）：
 * 1. 撞擊垃圾堆：石頭、水泥、瓦楞板、金屬大力撞擊的不規則刺耳巨響（每次隨機不重複）
 * 2. 平常爬行/移動（無撞擊時）：持續性的石頭、水泥、瓦楞板、金屬互相碰撞、摩擦、拖地，
 *    以及讓人聽起來像刮黑板般不適的刺耳摩擦聲
 * 3. 按下 M 的中央龍捲風暴：巨大的風聲（略小於撞擊爆響）摻雜狂躁版的垃圾碰撞與高速刮擦聲
 */
(function (global) {
  'use strict';

  const STATE_SLITHER = 0;
  const STATE_STRAIGHTEN = 1;
  const STATE_CHARGE = 2;
  const STATE_RECOVER = 3;

  const FUSION_IDLE = 0;
  const FUSION_EXPLODE = 1;
  const FUSION_VORTEX = 2;
  const FUSION_EXCHANGE = 3;
  const FUSION_COALESCE = 4;
  const FUSION_COMPLETE = 5;

  function randRange(min, max) {
    return min + Math.random() * (max - min);
  }

  function pickRandom(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  const CreatureSound = {
    ctx: null,
    initialized: false,
    unlocked: false,

    // Master bus
    masterGain: null,
    compressor: null,

    // Shared noise buffers & waveshapers
    whiteNoiseBuf: null,
    pinkNoiseBuf: null,
    gritNoiseBuf: null,
    harshClipCurve: null,
    softClipCurve: null,

    // Continuous crawling / dragging / chalkboard-screech nodes
    dragLowGain: null,
    dragLowFilter: null,
    dragMidGain: null,
    dragMidFilter: null,
    corrGain: null,
    corrFilter: null,
    corrFlutterLfo: null,
    corrFlutterDepth: null,

    // Chalkboard stick-slip screech nodes
    screechOscA: null,
    screechOscB: null,
    screechWobbleLfo: null,
    screechWobbleDepthA: null,
    screechWobbleDepthB: null,
    screechFilter1: null,
    screechFilter2: null,
    screechGain: null,

    // Vortex wind nodes (M action)
    windLowFilter: null,
    windLowGain: null,
    windHowlFilter1: null,
    windHowlFilter2: null,
    windHowlLfo1: null,
    windHowlLfo2: null,
    windHowlLfoGain1: null,
    windHowlLfoGain2: null,
    windHowlGain: null,

    // Schedulers & anti-repetition state
    nextMicroCollisionAt: 0,
    nextVortexCollisionAt: 0,
    lastImpactRegister: -1,
    lastKnockByCreature: {},
    prevFusionState: FUSION_IDLE,
    internalTime: 0,

    initAutoUnlock() {
      const unlockHandler = () => {
        this.ensureStarted();
      };
      window.addEventListener('pointerdown', unlockHandler, { capture: true, passive: true });
      window.addEventListener('mousedown', unlockHandler, { capture: true, passive: true });
      window.addEventListener('keydown', unlockHandler, { capture: true, passive: true });
      window.addEventListener('touchstart', unlockHandler, { capture: true, passive: true });

      const statusEl = document.getElementById('audio-status');
      if (statusEl) {
        statusEl.addEventListener('click', unlockHandler);
      }
      this.updateStatusBadge(false);
    },

    ensureStarted() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
        this.buildAudioGraph();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().then(() => {
          this.unlocked = (this.ctx.state === 'running');
          this.updateStatusBadge(false);
        }).catch(() => {});
      } else {
        this.unlocked = (this.ctx.state === 'running');
        this.updateStatusBadge(false);
      }
    },

    updateStatusBadge(isPaused) {
      const el = document.getElementById('audio-status');
      if (!el) return;
      if (!this.ctx || this.ctx.state !== 'running') {
        el.textContent = '🔇 點擊畫面或按任意鍵開啟生物音效';
        el.className = 'hud audio-pill locked';
      } else if (isPaused) {
        el.textContent = '⏸ 音效已隨畫面暫停';
        el.className = 'hud audio-pill paused';
      } else {
        el.textContent = '🔊 生物音效運作中';
        el.className = 'hud audio-pill active';
      }
    },

    createNoiseBuffers() {
      const sr = this.ctx.sampleRate;

      // 1. White noise (4.7s)
      const wLen = Math.floor(sr * 4.7);
      this.whiteNoiseBuf = this.ctx.createBuffer(1, wLen, sr);
      const wData = this.whiteNoiseBuf.getChannelData(0);
      for (let i = 0; i < wLen; i++) {
        wData[i] = Math.random() * 2 - 1;
      }

      // 2. Pink noise (5.1s, Paul Kellet filter)
      const pLen = Math.floor(sr * 5.1);
      this.pinkNoiseBuf = this.ctx.createBuffer(1, pLen, sr);
      const pData = this.pinkNoiseBuf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < pLen; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        pData[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
        b6 = white * 0.115926;
      }

      // 3. Granular grit/gravel noise (3.9s) - irregular cracks & drag spikes
      const gLen = Math.floor(sr * 3.9);
      this.gritNoiseBuf = this.ctx.createBuffer(1, gLen, sr);
      const gData = this.gritNoiseBuf.getChannelData(0);
      let hold = 0;
      for (let i = 0; i < gLen; i++) {
        const r = Math.random();
        if (r < 0.045) {
          hold = (Math.random() * 2 - 1) * randRange(0.55, 1.0);
        } else if (r < 0.18) {
          hold *= 0.65;
        } else {
          hold *= 0.88;
        }
        gData[i] = hold + (Math.random() * 2 - 1) * 0.14;
      }
    },

    makeDistortionCurve(amount, asymmetric) {
      const n = 1024;
      const curve = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = (i * 2) / n - 1;
        if (asymmetric) {
          const shifted = x + 0.12;
          curve[i] = Math.tanh(shifted * amount) - Math.tanh(0.12 * amount);
        } else {
          curve[i] = Math.tanh(x * amount);
        }
      }
      return curve;
    },

    createLoopSource(buffer, playbackRate = 1.0, offset = 0) {
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.playbackRate.value = playbackRate;
      src.start(0, offset % buffer.duration);
      return src;
    },

    buildAudioGraph() {
      if (this.initialized) return;
      this.initialized = true;

      this.createNoiseBuffers();
      this.harshClipCurve = this.makeDistortionCurve(14, true);
      this.softClipCurve = this.makeDistortionCurve(4.5, false);

      // Master compressor + gain
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -6;
      this.compressor.knee.value = 10;
      this.compressor.ratio.value = 5;
      this.compressor.attack.value = 0.002;
      this.compressor.release.value = 0.14;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.0;

      this.masterGain.connect(this.compressor);
      this.compressor.connect(this.ctx.destination);

      // =====================================================
      // 1. 持續拖地與碎石水泥摩擦底噪 (Dragging & Concrete Grit)
      // =====================================================
      const dragPinkSrc = this.createLoopSource(this.pinkNoiseBuf, 0.92, 0.4);
      this.dragLowFilter = this.ctx.createBiquadFilter();
      this.dragLowFilter.type = 'bandpass';
      this.dragLowFilter.frequency.value = 220;
      this.dragLowFilter.Q.value = 1.6;
      this.dragLowGain = this.ctx.createGain();
      this.dragLowGain.gain.value = 0.0;
      dragPinkSrc.connect(this.dragLowFilter);
      this.dragLowFilter.connect(this.dragLowGain);
      this.dragLowGain.connect(this.masterGain);

      const dragGritSrc = this.createLoopSource(this.gritNoiseBuf, 1.08, 1.3);
      this.dragMidFilter = this.ctx.createBiquadFilter();
      this.dragMidFilter.type = 'bandpass';
      this.dragMidFilter.frequency.value = 780;
      this.dragMidFilter.Q.value = 2.0;
      this.dragMidGain = this.ctx.createGain();
      this.dragMidGain.gain.value = 0.0;
      dragGritSrc.connect(this.dragMidFilter);
      this.dragMidFilter.connect(this.dragMidGain);
      this.dragMidGain.connect(this.masterGain);

      // =====================================================
      // 2. 瓦楞板拖地起伏刮擦聲 (Corrugated Ridged Scraping)
      // =====================================================
      const corrSrc = this.createLoopSource(this.whiteNoiseBuf, 1.0, 2.1);
      this.corrFilter = this.ctx.createBiquadFilter();
      this.corrFilter.type = 'bandpass';
      this.corrFilter.frequency.value = 1250;
      this.corrFilter.Q.value = 3.2;

      const corrModGain = this.ctx.createGain();
      corrModGain.gain.value = 0.5;

      this.corrFlutterLfo = this.ctx.createOscillator();
      this.corrFlutterLfo.type = 'triangle';
      this.corrFlutterLfo.frequency.value = 21;
      this.corrFlutterDepth = this.ctx.createGain();
      this.corrFlutterDepth.gain.value = 0.45;
      this.corrFlutterLfo.connect(this.corrFlutterDepth);
      this.corrFlutterDepth.connect(corrModGain.gain);
      this.corrFlutterLfo.start();

      this.corrGain = this.ctx.createGain();
      this.corrGain.gain.value = 0.0;

      corrSrc.connect(this.corrFilter);
      this.corrFilter.connect(corrModGain);
      corrModGain.connect(this.corrGain);
      this.corrGain.connect(this.masterGain);

      // =====================================================
      // 3. 刮黑板般的不適刺耳摩擦聲 (Chalkboard Stick-Slip Screech)
      // =====================================================
      this.screechOscA = this.ctx.createOscillator();
      this.screechOscA.type = 'sawtooth';
      this.screechOscA.frequency.value = 213;

      this.screechOscB = this.ctx.createOscillator();
      this.screechOscB.type = 'sawtooth';
      this.screechOscB.frequency.value = 307;

      const screechNoise = this.createLoopSource(this.whiteNoiseBuf, 1.15, 0.8);
      const screechNoiseGain = this.ctx.createGain();
      screechNoiseGain.gain.value = 0.65;

      this.screechWobbleLfo = this.ctx.createOscillator();
      this.screechWobbleLfo.type = 'sawtooth';
      this.screechWobbleLfo.frequency.value = 29;
      this.screechWobbleDepthA = this.ctx.createGain();
      this.screechWobbleDepthA.gain.value = 34;
      this.screechWobbleDepthB = this.ctx.createGain();
      this.screechWobbleDepthB.gain.value = 47;
      this.screechWobbleLfo.connect(this.screechWobbleDepthA);
      this.screechWobbleLfo.connect(this.screechWobbleDepthB);
      this.screechWobbleDepthA.connect(this.screechOscA.frequency);
      this.screechWobbleDepthB.connect(this.screechOscB.frequency);
      this.screechWobbleLfo.start();

      const oscGainA = this.ctx.createGain();
      oscGainA.gain.value = 0.28;
      const oscGainB = this.ctx.createGain();
      oscGainB.gain.value = 0.24;

      const screechShaper = this.ctx.createWaveShaper();
      screechShaper.curve = this.harshClipCurve;
      screechShaper.oversample = '2x';

      this.screechOscA.connect(oscGainA);
      this.screechOscB.connect(oscGainB);
      screechNoise.connect(screechNoiseGain);
      oscGainA.connect(screechShaper);
      oscGainB.connect(screechShaper);
      screechNoiseGain.connect(screechShaper);

      this.screechOscA.start();
      this.screechOscB.start();

      // Dual high-Q resonant filters in the painful 2.4kHz - 4.5kHz zone
      this.screechFilter1 = this.ctx.createBiquadFilter();
      this.screechFilter1.type = 'bandpass';
      this.screechFilter1.frequency.value = 2850;
      this.screechFilter1.Q.value = 24;

      this.screechFilter2 = this.ctx.createBiquadFilter();
      this.screechFilter2.type = 'bandpass';
      this.screechFilter2.frequency.value = 3780;
      this.screechFilter2.Q.value = 28;

      this.screechGain = this.ctx.createGain();
      this.screechGain.gain.value = 0.0;

      screechShaper.connect(this.screechFilter1);
      screechShaper.connect(this.screechFilter2);
      this.screechFilter1.connect(this.screechGain);
      this.screechFilter2.connect(this.screechGain);
      this.screechGain.connect(this.masterGain);

      // =====================================================
      // 4. M 鍵龍捲風暴強風聲 (Vortex Roaring Wind)
      // =====================================================
      const windPink = this.createLoopSource(this.pinkNoiseBuf, 1.05, 1.9);
      this.windLowFilter = this.ctx.createBiquadFilter();
      this.windLowFilter.type = 'lowpass';
      this.windLowFilter.frequency.value = 220;
      this.windLowFilter.Q.value = 1.4;
      this.windLowGain = this.ctx.createGain();
      this.windLowGain.gain.value = 0.0;
      windPink.connect(this.windLowFilter);
      this.windLowFilter.connect(this.windLowGain);
      this.windLowGain.connect(this.masterGain);

      const windWhite = this.createLoopSource(this.whiteNoiseBuf, 0.96, 0.5);
      this.windHowlFilter1 = this.ctx.createBiquadFilter();
      this.windHowlFilter1.type = 'bandpass';
      this.windHowlFilter1.frequency.value = 460;
      this.windHowlFilter1.Q.value = 3.8;

      this.windHowlFilter2 = this.ctx.createBiquadFilter();
      this.windHowlFilter2.type = 'bandpass';
      this.windHowlFilter2.frequency.value = 820;
      this.windHowlFilter2.Q.value = 4.6;

      this.windHowlLfo1 = this.ctx.createOscillator();
      this.windHowlLfo1.type = 'sine';
      this.windHowlLfo1.frequency.value = 0.7;
      this.windHowlLfoGain1 = this.ctx.createGain();
      this.windHowlLfoGain1.gain.value = 240;
      this.windHowlLfo1.connect(this.windHowlLfoGain1);
      this.windHowlLfoGain1.connect(this.windHowlFilter1.frequency);
      this.windHowlLfo1.start();

      this.windHowlLfo2 = this.ctx.createOscillator();
      this.windHowlLfo2.type = 'sine';
      this.windHowlLfo2.frequency.value = 1.15;
      this.windHowlLfoGain2 = this.ctx.createGain();
      this.windHowlLfoGain2.gain.value = 380;
      this.windHowlLfo2.connect(this.windHowlLfoGain2);
      this.windHowlLfoGain2.connect(this.windHowlFilter2.frequency);
      this.windHowlLfo2.start();

      this.windHowlGain = this.ctx.createGain();
      this.windHowlGain.gain.value = 0.0;

      windWhite.connect(this.windHowlFilter1);
      windWhite.connect(this.windHowlFilter2);
      this.windHowlFilter1.connect(this.windHowlGain);
      this.windHowlFilter2.connect(this.windHowlGain);
      this.windHowlGain.connect(this.masterGain);
    },

    /**
     * 每幀更新連續聲音（爬行拖地、刮黑板摩擦、微碰撞、M 風暴）
     */
    update(params) {
      if (!this.ctx || !this.initialized) return;

      const {
        isPaused,
        visibleCreatures,
        fusionActive,
        fusionState,
        fusionVortexSpeed,
        fusionVortexAngle
      } = params;

      this.updateStatusBadge(isPaused);

      if (this.ctx.state !== 'running') return;

      const now = this.ctx.currentTime;
      if (isPaused || !visibleCreatures || visibleCreatures.length === 0) {
        this.masterGain.gain.setTargetAtTime(0.0, now, 0.035);
        this.prevFusionState = fusionState;
        return;
      }

      this.masterGain.gain.setTargetAtTime(0.95, now, 0.04);
      this.internalTime += 0.016;

      // 計算可見生物的平均運動強度與最高警戒狀態
      let energySum = 0;
      let chargeFactor = 0;
      let straightenFactor = 0;
      let waveModSum = 0;

      for (const c of visibleCreatures) {
        const wave = Math.abs(Math.sin(c.slitherWave || 0));
        waveModSum += wave;
        if (c.currentState === STATE_CHARGE) {
          energySum += 1.75;
          chargeFactor = 1.0;
        } else if (c.currentState === STATE_STRAIGHTEN) {
          energySum += 1.15;
          straightenFactor = Math.max(straightenFactor, c.straightenProgress || 0.5);
        } else if (c.currentState === STATE_RECOVER) {
          energySum += 0.9;
        } else {
          // 正常爬行 / 旋轉：確保一直都有聲音
          energySum += 0.65 + wave * 0.45;
        }
      }

      const countFactor = Math.min(1.65, 0.72 + visibleCreatures.length * 0.22);
      const avgEnergy = Math.min(1.6, energySum / visibleCreatures.length);
      const avgWave = waveModSum / visibleCreatures.length;

      // 判定 M 鍵風暴程度 (0..1)
      let vortexStrength = 0;
      if (fusionActive) {
        if (fusionState === FUSION_EXPLODE) vortexStrength = 0.58;
        else if (fusionState === FUSION_VORTEX) vortexStrength = 0.96;
        else if (fusionState === FUSION_EXCHANGE) vortexStrength = 1.0;
        else if (fusionState === FUSION_COALESCE) vortexStrength = 0.42;
      }

      // 觸發風暴關鍵轉換音效
      if (fusionActive && fusionState !== this.prevFusionState) {
        if (fusionState === FUSION_EXPLODE) {
          this.triggerDeconstructBurst();
        } else if (fusionState === FUSION_EXCHANGE) {
          this.triggerExchangeCrunch();
        }
      }
      this.prevFusionState = fusionState;

      // -----------------------------------------------------
      // A. 更新拖地、瓦楞板摩擦與刮黑板摩擦聲
      // -----------------------------------------------------
      const t = this.internalTime;
      const chaoticDrift1 = Math.sin(t * 1.73) * 0.5 + Math.sin(t * 4.19) * 0.35 + Math.sin(t * 9.7) * 0.15;
      const chaoticDrift2 = Math.cos(t * 2.31) * 0.5 + Math.sin(t * 5.87) * 0.35 + Math.cos(t * 11.3) * 0.15;

      const crawlBase = countFactor * avgEnergy;
      const manicMult = 1.0 + vortexStrength * 1.45;

      // 1. 石頭/水泥拖地底噪（一直都在）
      const dragLowLevel = Math.min(0.45, (0.14 + crawlBase * 0.09) * (1 + vortexStrength * 0.5));
      const dragMidLevel = Math.min(0.42, (0.11 + crawlBase * 0.08 + avgWave * 0.05) * manicMult);
      this.dragLowGain.gain.setTargetAtTime(dragLowLevel, now, 0.05);
      this.dragMidGain.gain.setTargetAtTime(dragMidLevel, now, 0.05);
      this.dragLowFilter.frequency.setTargetAtTime(175 + avgEnergy * 110 + chaoticDrift1 * 45 + vortexStrength * 120, now, 0.06);
      this.dragMidFilter.frequency.setTargetAtTime(680 + avgWave * 360 + chaoticDrift2 * 180 + vortexStrength * 450, now, 0.06);

      // 2. 瓦楞板起伏刮擦
      const corrLevel = Math.min(0.38, (0.075 + crawlBase * 0.06 + chargeFactor * 0.08) * manicMult);
      this.corrGain.gain.setTargetAtTime(corrLevel, now, 0.05);
      this.corrFilter.frequency.setTargetAtTime(1050 + avgWave * 480 + chaoticDrift1 * 220 + vortexStrength * 600, now, 0.06);
      this.corrFlutterLfo.frequency.setTargetAtTime(16 + avgEnergy * 9 + chargeFactor * 14 + vortexStrength * 24, now, 0.05);

      // 3. 刮黑板不適高頻摩擦（一直保持明顯存在感，並隨爬行不規則起伏）
      const screechLevel = Math.min(
        0.34,
        (0.085 + avgWave * 0.065 + straightenFactor * 0.06 + chargeFactor * 0.08) *
          (0.85 + countFactor * 0.22) *
          (1 + vortexStrength * 0.85)
      );
      this.screechGain.gain.setTargetAtTime(screechLevel, now, 0.045);

      // 讓刮黑板頻率不斷不規則飄移，避免變成單調死音
      this.screechOscA.frequency.setTargetAtTime(185 + chaoticDrift1 * 55 + avgWave * 42 + vortexStrength * 110, now, 0.05);
      this.screechOscB.frequency.setTargetAtTime(275 + chaoticDrift2 * 72 + straightenFactor * 65 + vortexStrength * 145, now, 0.05);
      this.screechWobbleLfo.frequency.setTargetAtTime(22 + Math.abs(chaoticDrift1) * 16 + vortexStrength * 26, now, 0.05);
      this.screechFilter1.frequency.setTargetAtTime(2550 + chaoticDrift1 * 480 + avgWave * 320 + vortexStrength * 450, now, 0.05);
      this.screechFilter2.frequency.setTargetAtTime(3550 + chaoticDrift2 * 560 + chargeFactor * 420 + vortexStrength * 520, now, 0.05);

      // -----------------------------------------------------
      // B. 持續性的元素互相微碰撞排程（石頭/水泥/瓦楞板/金屬）
      // -----------------------------------------------------
      if (now >= this.nextMicroCollisionAt) {
        const minGap = Math.max(0.055, 0.145 - countFactor * 0.03 - chargeFactor * 0.04);
        const maxGap = Math.max(0.11, 0.28 - countFactor * 0.04 - chargeFactor * 0.06);
        this.nextMicroCollisionAt = now + randRange(minGap, maxGap);
        this.spawnMicroCollision(0.24 + avgEnergy * 0.14, randRange(-0.65, 0.65), false);
      }

      // -----------------------------------------------------
      // C. M 鍵龍捲風暴：超大風聲（略小於撞擊爆響）+ 狂躁版碰撞
      // -----------------------------------------------------
      if (vortexStrength > 0.02) {
        const speedRatio = Math.min(1.0, (fusionVortexSpeed || 0.05) / 0.22);
        const windAmp = vortexStrength * (0.45 + speedRatio * 0.55);

        // 巨大風聲（低頻壓迫感 + 呼嘯旋轉風切，音量略小於撞擊爆響）
        this.windLowGain.gain.setTargetAtTime(0.38 * windAmp, now, 0.06);
        this.windHowlGain.gain.setTargetAtTime(0.35 * windAmp, now, 0.06);

        this.windLowFilter.frequency.setTargetAtTime(160 + speedRatio * 340 + chaoticDrift1 * 60, now, 0.07);
        this.windHowlFilter1.frequency.setTargetAtTime(380 + speedRatio * 420, now, 0.08);
        this.windHowlFilter2.frequency.setTargetAtTime(660 + speedRatio * 680, now, 0.08);
        this.windHowlLfo1.frequency.setTargetAtTime(0.6 + speedRatio * 1.9, now, 0.08);
        this.windHowlLfo2.frequency.setTargetAtTime(0.95 + speedRatio * 2.5, now, 0.08);

        // 狂躁版垃圾時不時互相碰撞（高頻率、高能量、隨龍捲風左右盤旋）
        if (now >= this.nextVortexCollisionAt) {
          const vMin = 0.028 + (1 - vortexStrength) * 0.06;
          const vMax = 0.085 + (1 - vortexStrength) * 0.14;
          this.nextVortexCollisionAt = now + randRange(vMin, vMax);
          const swirlPan = Math.sin((fusionVortexAngle || 0) + randRange(-0.9, 0.9)) * 0.85;
          this.spawnMicroCollision(0.42 + vortexStrength * 0.36, swirlPan, true);
        }
      } else {
        this.windLowGain.gain.setTargetAtTime(0.0, now, 0.09);
        this.windHowlGain.gain.setTargetAtTime(0.0, now, 0.09);
      }
    },

    /**
     * 單次垃圾元素碰撞（爬行微碰撞 或 風暴狂躁版碰撞）
     */
    spawnMicroCollision(intensity, panVal, isManic) {
      if (!this.ctx || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      const materials = ['stone', 'concrete', 'corrugated', 'metal', 'chalk_scrape'];
      const mat = pickRandom(materials);

      const panner = this.ctx.createStereoPanner();
      panner.pan.value = Math.max(-0.9, Math.min(0.9, panVal));
      panner.connect(this.masterGain);

      if (mat === 'stone') {
        // 石頭敲擊：短促硬脆高頻顆粒 + 厚實中低頻敲塊
        this.playFilteredBurst(now, this.gritNoiseBuf, randRange(520, 1450), randRange(4.0, 8.5), randRange(0.035, 0.08), intensity * randRange(0.45, 0.85), panner, isManic);
        this.playPitchDrop(now, randRange(130, 240), randRange(55, 90), randRange(0.05, 0.1), intensity * 0.45, panner);
      } else if (mat === 'concrete') {
        // 水泥碎塊摩擦與撞擊
        this.playFilteredBurst(now, this.pinkNoiseBuf, randRange(220, 560), randRange(1.8, 3.8), randRange(0.07, 0.18), intensity * randRange(0.55, 0.95), panner, true);
        if (Math.random() < 0.65) {
          this.playFilteredBurst(now + randRange(0.01, 0.03), this.whiteNoiseBuf, randRange(1400, 2800), 3.0, randRange(0.04, 0.09), intensity * 0.4, panner, false);
        }
      } else if (mat === 'corrugated') {
        // 瓦楞板拍擊與彈振
        this.playCorrugatedFlutter(now, randRange(340, 760), randRange(1600, 2700), randRange(0.09, 0.2), intensity * randRange(0.45, 0.85), panner);
      } else if (mat === 'metal') {
        // 金屬不諧和刺耳撞擊
        const baseF = isManic ? randRange(750, 2800) : randRange(1100, 3600);
        this.playMetalClang(now, baseF, randRange(0.07, 0.22), intensity * (isManic ? 0.62 : 0.42), panner, isManic);
      } else {
        // 尖銳短刮擦（像指甲/金屬瞬間刮過水泥或黑板）
        this.playShortScreech(now, randRange(2300, 4600), randRange(0.07, 0.17), intensity * (isManic ? 0.55 : 0.36), panner);
      }

      // 狂躁模式下有較高機率連帶濺起第二個不同材質撞擊
      if (isManic && Math.random() < 0.52) {
        const delay = randRange(0.015, 0.045);
        this.playMetalClang(now + delay, randRange(1400, 4400), randRange(0.06, 0.16), intensity * 0.42, panner, true);
      }
    },

    /**
     * 生物大力撞擊垃圾堆：石頭、水泥、瓦楞板、金屬混合的隨機不規則刺耳巨響
     */
    triggerTrashImpact(strength = 1.0, creatureId = 0) {
      if (!this.ctx || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;

      // 避開與上一次相同的頻率區間，降低重複感
      let register = Math.floor(Math.random() * 4);
      if (register === this.lastImpactRegister) {
        register = (register + 1 + Math.floor(Math.random() * 3)) % 4;
      }
      this.lastImpactRegister = register;

      const regBaseFreqs = [340, 510, 720, 940];
      const baseMetal = regBaseFreqs[register] * randRange(0.86, 1.18);

      const masterPan = this.ctx.createStereoPanner();
      masterPan.pan.value = randRange(-0.35, 0.35);
      masterPan.connect(this.masterGain);

      // 1. 超重水泥石塊衝擊低頻 (0ms)
      this.playPitchDrop(now, randRange(115, 175), randRange(26, 42), randRange(0.22, 0.34), 1.05 * strength, masterPan, true);
      this.playFilteredBurst(now, this.pinkNoiseBuf, randRange(220, 390), 1.4, randRange(0.28, 0.44), 1.0 * strength, masterPan, true);

      // 2. 刺耳金屬狂暴撞擊 + FM 不諧和尖嘯 (0ms - 18ms)
      this.playMetalCrashFM(now + randRange(0, 0.012), baseMetal, randRange(0.26, 0.48), 0.95 * strength, masterPan);
      this.playMetalClang(now + randRange(0.004, 0.022), baseMetal * randRange(2.8, 4.6), randRange(0.22, 0.42), 0.82 * strength, masterPan, true);

      // 3. 瓦楞板劇烈拍打撕裂振動 (8ms - 35ms)
      this.playCorrugatedFlutter(
        now + randRange(0.008, 0.032),
        randRange(260, 480),
        randRange(1800, 3300),
        randRange(0.24, 0.42),
        0.92 * strength,
        masterPan
      );

      // 4. 刺耳高頻刮擦爆裂（水泥碎裂與金屬刮擦）
      this.playShortScreech(now + randRange(0.005, 0.025), randRange(2500, 4400), randRange(0.16, 0.30), 0.72 * strength, masterPan);
      this.playFilteredBurst(now, this.gritNoiseBuf, randRange(1200, 2600), 2.2, randRange(0.22, 0.38), 0.88 * strength, masterPan, true);

      // 5. 隨機不規則飛散殘骸連鎖撞擊（5~9 個時間錯落的隨機物件）
      const debrisCount = Math.floor(randRange(5, 10));
      let cursor = 0.035;
      for (let i = 0; i < debrisCount; i++) {
        cursor += randRange(0.025, 0.095);
        const decayFactor = Math.max(0.22, 1.0 - i * 0.1) * strength;
        const p = this.ctx.createStereoPanner();
        p.pan.value = randRange(-0.85, 0.85);
        p.connect(this.masterGain);

        const kind = Math.random();
        if (kind < 0.28) {
          // 金屬罐/鐵片彈跳撞擊
          this.playMetalClang(now + cursor, randRange(1200, 5400), randRange(0.10, 0.28), 0.65 * decayFactor, p, true);
        } else if (kind < 0.56) {
          // 石頭/紅磚砸地
          this.playPitchDrop(now + cursor, randRange(120, 260), randRange(45, 85), randRange(0.07, 0.14), 0.65 * decayFactor, p, false);
          this.playFilteredBurst(now + cursor, this.gritNoiseBuf, randRange(600, 1800), 4.5, randRange(0.06, 0.14), 0.62 * decayFactor, p, true);
        } else if (kind < 0.8) {
          // 瓦楞板/木箱翻滾拍地
          this.playCorrugatedFlutter(now + cursor, randRange(300, 650), randRange(1500, 2900), randRange(0.12, 0.24), 0.68 * decayFactor, p);
        } else {
          // 碎玻璃/尖刺金屬刮擦
          this.playShortScreech(now + cursor, randRange(2800, 5600), randRange(0.08, 0.18), 0.56 * decayFactor, p);
        }
      }
    },

    /**
     * 衝撞後敲飛地面零散垃圾的小撞擊（依物件材質發聲）
     */
    triggerDebrisKnock(itemType, creatureId = 0) {
      if (!this.ctx || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      const last = this.lastKnockByCreature[creatureId] || 0;
      if (now - last < 0.055) return;
      this.lastKnockByCreature[creatureId] = now;

      const panner = this.ctx.createStereoPanner();
      panner.pan.value = randRange(-0.7, 0.7);
      panner.connect(this.masterGain);

      if (itemType === 'can') {
        this.playMetalClang(now, randRange(1600, 4800), randRange(0.12, 0.25), 0.62, panner, true);
      } else if (itemType === 'brick') {
        this.playPitchDrop(now, randRange(130, 210), randRange(50, 80), 0.11, 0.65, panner, true);
        this.playFilteredBurst(now, this.gritNoiseBuf, randRange(650, 1500), 3.8, 0.12, 0.62, panner, true);
      } else if (itemType === 'corrugated') {
        this.playCorrugatedFlutter(now, randRange(320, 600), randRange(1700, 2800), 0.18, 0.65, panner);
      } else if (itemType === 'glass_shard') {
        this.playShortScreech(now, randRange(3200, 5800), 0.15, 0.62, panner);
        this.playMetalClang(now, randRange(3400, 6200), 0.12, 0.45, panner, false);
      } else {
        this.playPitchDrop(now, randRange(95, 155), 38, 0.14, 0.62, panner, false);
        this.playFilteredBurst(now, this.pinkNoiseBuf, randRange(240, 520), 2.0, 0.14, 0.55, panner, false);
      }
    },

    triggerDeconstructBurst() {
      if (!this.ctx || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      const p = this.ctx.createStereoPanner();
      p.pan.value = 0;
      p.connect(this.masterGain);
      this.playMetalCrashFM(now, randRange(420, 680), 0.34, 0.7, p);
      this.playCorrugatedFlutter(now + 0.02, 420, 2200, 0.28, 0.68, p);
      this.playShortScreech(now + 0.01, randRange(2700, 3900), 0.24, 0.62, p);
    },

    triggerExchangeCrunch() {
      if (!this.ctx || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      const p = this.ctx.createStereoPanner();
      p.pan.value = 0;
      p.connect(this.masterGain);
      this.playPitchDrop(now, 145, 32, 0.32, 0.85, p, true);
      this.playMetalCrashFM(now, randRange(520, 880), 0.42, 0.82, p);
      this.playShortScreech(now + 0.015, randRange(3100, 4800), 0.32, 0.72, p);
    },

    // =====================================================
    // 底層合成原語 (Synthesis Primitives)
    // =====================================================
    playPitchDrop(startTime, startFreq, endFreq, dur, gainPeak, dest, distort) {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(startFreq, startTime);
      osc.frequency.exponentialRampToValueAtTime(Math.max(18, endFreq), startTime + dur);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, startTime);
      g.gain.linearRampToValueAtTime(gainPeak, startTime + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, startTime + dur);

      if (distort) {
        const ws = this.ctx.createWaveShaper();
        ws.curve = this.softClipCurve;
        osc.connect(ws);
        ws.connect(g);
      } else {
        osc.connect(g);
      }
      g.connect(dest);
      osc.start(startTime);
      osc.stop(startTime + dur + 0.02);
    },

    playFilteredBurst(startTime, buf, freq, Q, dur, gainPeak, dest, distort) {
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = randRange(0.82, 1.24);

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(freq, startTime);
      filter.frequency.exponentialRampToValueAtTime(Math.max(80, freq * randRange(0.55, 1.35)), startTime + dur);
      filter.Q.value = Q;

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, startTime);
      g.gain.linearRampToValueAtTime(gainPeak, startTime + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, startTime + dur);

      src.connect(filter);
      if (distort) {
        const ws = this.ctx.createWaveShaper();
        ws.curve = this.harshClipCurve;
        filter.connect(ws);
        ws.connect(g);
      } else {
        filter.connect(g);
      }
      g.connect(dest);

      const offset = Math.random() * Math.max(0.1, buf.duration - dur - 0.1);
      src.start(startTime, offset, dur + 0.03);
    },

    playCorrugatedFlutter(startTime, lowFreq, highFreq, dur, gainPeak, dest) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.whiteNoiseBuf;

      const fLow = this.ctx.createBiquadFilter();
      fLow.type = 'bandpass';
      fLow.frequency.value = lowFreq;
      fLow.Q.value = 3.5;

      const fHigh = this.ctx.createBiquadFilter();
      fHigh.type = 'bandpass';
      fHigh.frequency.value = highFreq;
      fHigh.Q.value = 4.2;

      const flutterAmp = this.ctx.createGain();
      flutterAmp.gain.value = 0.55;

      const lfo = this.ctx.createOscillator();
      lfo.type = 'square';
      lfo.frequency.setValueAtTime(randRange(28, 62), startTime);
      lfo.frequency.exponentialRampToValueAtTime(randRange(14, 24), startTime + dur);
      const lfoDepth = this.ctx.createGain();
      lfoDepth.gain.value = 0.45;
      lfo.connect(lfoDepth);
      lfoDepth.connect(flutterAmp.gain);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, startTime);
      env.gain.linearRampToValueAtTime(gainPeak, startTime + 0.005);
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + dur);

      src.connect(fLow);
      src.connect(fHigh);
      fLow.connect(flutterAmp);
      fHigh.connect(flutterAmp);
      flutterAmp.connect(env);
      env.connect(dest);

      const offset = Math.random() * Math.max(0.1, this.whiteNoiseBuf.duration - dur - 0.1);
      src.start(startTime, offset, dur + 0.03);
      lfo.start(startTime);
      lfo.stop(startTime + dur + 0.03);
    },

    playMetalClang(startTime, baseFreq, dur, gainPeak, dest, harsh) {
      // 不諧和金屬倍頻比例
      const ratios = [1.0, 1.41 + randRange(-0.08, 0.08), 1.87 + randRange(-0.1, 0.1), 2.63 + randRange(-0.12, 0.12)];
      const mix = this.ctx.createGain();
      mix.gain.setValueAtTime(0.0001, startTime);
      mix.gain.linearRampToValueAtTime(gainPeak / ratios.length, startTime + 0.002);
      mix.gain.exponentialRampToValueAtTime(0.0001, startTime + dur);

      if (harsh) {
        const ws = this.ctx.createWaveShaper();
        ws.curve = this.harshClipCurve;
        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 950;
        mix.connect(ws);
        ws.connect(hp);
        hp.connect(dest);
      } else {
        mix.connect(dest);
      }

      for (let i = 0; i < ratios.length; i++) {
        const osc = this.ctx.createOscillator();
        osc.type = (i % 2 === 0) ? 'square' : 'sawtooth';
        const f = Math.min(11500, baseFreq * ratios[i]);
        osc.frequency.setValueAtTime(f, startTime);
        osc.frequency.exponentialRampToValueAtTime(Math.max(120, f * randRange(0.92, 1.04)), startTime + dur);
        osc.connect(mix);
        osc.start(startTime);
        osc.stop(startTime + dur + 0.02);
      }
    },

    playMetalCrashFM(startTime, carrierFreq, dur, gainPeak, dest) {
      const carrier = this.ctx.createOscillator();
      carrier.type = 'sawtooth';
      carrier.frequency.setValueAtTime(carrierFreq, startTime);
      carrier.frequency.exponentialRampToValueAtTime(Math.max(90, carrierFreq * randRange(0.6, 0.85)), startTime + dur);

      const mod = this.ctx.createOscillator();
      mod.type = 'square';
      mod.frequency.setValueAtTime(carrierFreq * pickRandom([1.414, 1.732, 2.236, 2.718]), startTime);

      const modGain = this.ctx.createGain();
      modGain.gain.setValueAtTime(carrierFreq * randRange(2.2, 3.8), startTime);
      modGain.gain.exponentialRampToValueAtTime(40, startTime + dur);

      mod.connect(modGain);
      modGain.connect(carrier.frequency);

      const ws = this.ctx.createWaveShaper();
      ws.curve = this.harshClipCurve;

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(randRange(1800, 3400), startTime);
      bp.Q.value = 1.6;

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, startTime);
      env.gain.linearRampToValueAtTime(gainPeak, startTime + 0.003);
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + dur);

      carrier.connect(ws);
      ws.connect(bp);
      bp.connect(env);
      env.connect(dest);

      carrier.start(startTime);
      mod.start(startTime);
      carrier.stop(startTime + dur + 0.03);
      mod.stop(startTime + dur + 0.03);
    },

    playShortScreech(startTime, centerFreq, dur, gainPeak, dest) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(randRange(190, 360), startTime);
      osc.frequency.linearRampToValueAtTime(randRange(240, 480), startTime + dur);

      const src = this.ctx.createBufferSource();
      src.buffer = this.whiteNoiseBuf;

      const ws = this.ctx.createWaveShaper();
      ws.curve = this.harshClipCurve;

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(centerFreq, startTime);
      bp.frequency.linearRampToValueAtTime(centerFreq * randRange(0.82, 1.25), startTime + dur);
      bp.Q.value = randRange(16, 28);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, startTime);
      env.gain.linearRampToValueAtTime(gainPeak, startTime + 0.008);
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + dur);

      osc.connect(ws);
      src.connect(ws);
      ws.connect(bp);
      bp.connect(env);
      env.connect(dest);

      const offset = Math.random() * Math.max(0.1, this.whiteNoiseBuf.duration - dur - 0.1);
      src.start(startTime, offset, dur + 0.02);
      osc.start(startTime);
      osc.stop(startTime + dur + 0.02);
    }
  };

  global.CreatureSound = CreatureSound;
})(window);
