/* StudyLock Mobile PWA - Xử lý 100% cục bộ (Privacy-first) */
(() => {
  const STORAGE_KEY = "studylock_mobile_state_v1";
  const DEFAULT_PIN = "1234";
  const SEED_VERSION = 2;
  const BANK_PAGE_SIZE = 50;
  const GRADES = [6, 7, 8, 9];
  const SUBJECTS = ["Toán", "Tiếng Anh"];

  function todayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function yesterdayStr() {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  async function sha256(text) {
    if (window.crypto && window.crypto.subtle) {
      const data = new TextEncoder().encode("studylock:" + text.trim());
      const buf = await window.crypto.subtle.digest("SHA-256", data);
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
    // Fallback đơn giản cho ngữ cảnh không HTTPS
    let h = 2166136261;
    const s = "studylock:" + text.trim();
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return "fb_" + (h >>> 0).toString(16);
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) {
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
    }
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }

  function normalize(val) {
    return String(val || "").trim().toLowerCase().replace(/\s+/g, " ");
  }

  function checkQuestionAnswer(q, userInput) {
    const expected = normalize(q.answer);
    const actual = normalize(userInput);
    if (!actual) return false;
    if (q.q_type === "multiple_choice") {
      return actual.slice(0, 1).toUpperCase() === expected.slice(0, 1).toUpperCase();
    }
    if (actual === expected || actual.replace(",", ".") === expected.replace(",", ".")) {
      return true;
    }
    const aNum = Number(actual.replace(",", "."));
    const eNum = Number(expected.replace(",", "."));
    if (!Number.isNaN(aNum) && !Number.isNaN(eNum) && Math.abs(aNum - eNum) < 1e-9) {
      return true;
    }
    return false;
  }

  function defaultState() {
    return {
      settings: {
        timerMinutes: 45,
        requiredCorrect: 3,
        rewardMinutes: 30,
        dailyLimitMinutes: 0,
        grades: [6, 7, 8, 9],
        subjects: ["Toán", "Tiếng Anh"],
        antiSpam: true,
        xpRedeemCost: 100,
        xpRedeemMinutes: 5,
        scheduleEnabled: false,
        schedules: [
          {
            id: 1,
            label: "Giờ học buổi tối",
            start: "19:30",
            end: "21:00",
            days: [1, 2, 3, 4, 5],
            enabled: true,
          },
        ],
      },
      triggeredScheduleKeys: {},
      activeLock: {
        locked: false,
        reason: "",
        correct: 0,
        attempts: 0,
        roundsCompleted: 0,
        roundCorrect: 0,
        savedRemainingSec: 0,
      },
      pinHash: "",
      seedVersion: SEED_VERSION,
      questions: (window.SEED_QUESTIONS || []).map((q, i) => ({ ...q, id: q.id || i + 1 })),
      stats: {
        locks: 0,
        unlocks: 0,
        correctAnswers: 0,
        xp: 0,
        streakDays: 0,
        lastStudyDate: "",
      },
      dailyUsage: {
        date: todayStr(),
        seconds: 0,
      },
      logs: [],
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        ...defaultState(),
        ...parsed,
        seedVersion: parsed.seedVersion || 1,
        settings: { ...defaultState().settings, ...(parsed.settings || {}) },
        stats: { ...defaultState().stats, ...(parsed.stats || {}) },
        dailyUsage: { ...defaultState().dailyUsage, ...(parsed.dailyUsage || {}) },
      };
    } catch {
      return defaultState();
    }
  }

  const state = loadState();
  let parentUnlocked = false;
  let bankVisibleCount = BANK_PAGE_SIZE;
  let timer = {
    durationSec: state.settings.timerMinutes * 60,
    remainingSec: state.settings.timerMinutes * 60,
    running: false,
    paused: false,
    intervalId: null,
  };
  let quiz = {
    open: false,
    pool: [],
    current: null,
    selectedOption: "",
    correct: 0,
    attempts: 0,
    roundsCompleted: 0,
    roundCorrect: 0,
    savedRemainingSec: 0,
    awaitingNext: false,
    consecutiveWrong: 0,
    cooldownId: null,
    cooldownSec: 0,
  };

  function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function ensureDailyDate() {
    const t = todayStr();
    if (state.dailyUsage.date !== t) {
      state.dailyUsage.date = t;
      state.dailyUsage.seconds = 0;
      saveState();
    }
  }

  function addLog(type, detail, scoreText = "") {
    state.logs.unshift({
      time: new Date().toLocaleString("vi-VN"),
      type,
      detail,
      scoreText,
    });
    state.logs = state.logs.slice(0, 50);
    saveState();
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2600);
  }

  // ---------------- Modal helpers ----------------
  const modalBackdrop = document.getElementById("modalBackdrop");
  const modalCard = document.getElementById("modalCard");

  function closeModal() {
    modalBackdrop.classList.remove("open");
    modalCard.innerHTML = "";
  }

  modalBackdrop.addEventListener("click", (e) => {
    if (e.target === modalBackdrop) closeModal();
  });

  function promptPin(title, desc, onSuccess) {
    modalCard.innerHTML = `
      <div class="section-title">${title}</div>
      <p class="muted" style="margin-top:0;">${desc}</p>
      <div class="field">
        <input type="password" id="modalPinInput" inputmode="numeric" maxlength="8" placeholder="Nhập mã PIN (4–8 số)" />
      </div>
      <div id="modalPinErr" class="muted" style="color:#dc2626;font-weight:700;margin-bottom:8px;"></div>
      <div class="row-inline" style="justify-content:flex-end;">
        <button class="btn btn-sm" id="modalCancel">Hủy</button>
        <button class="btn btn-primary btn-sm" id="modalConfirm">Xác nhận</button>
      </div>
    `;
    modalBackdrop.classList.add("open");
    const inp = document.getElementById("modalPinInput");
    inp.focus();

    async function verify() {
      const h = await sha256(inp.value);
      if (h === state.pinHash) {
        closeModal();
        onSuccess();
      } else {
        document.getElementById("modalPinErr").textContent = "Mã PIN không chính xác.";
        inp.select();
      }
    }

    document.getElementById("modalCancel").onclick = closeModal;
    document.getElementById("modalConfirm").onclick = verify;
    inp.onkeydown = (e) => {
      if (e.key === "Enter") verify();
    };
  }

  // ---------------- Tabs ----------------
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${target}`));
      if (target === "bank") renderQuestionBank();
      if (target === "stats") renderLogs();
      if (target === "parent") renderParentSettings();
    });
  });

  // ---------------- Render Dashboard ----------------
  function renderHome() {
    ensureDailyDate();
    document.getElementById("timerDisplay").textContent = formatTime(timer.remainingSec);
    const pct = timer.durationSec > 0 ? Math.min(100, Math.round(((timer.durationSec - timer.remainingSec) / timer.durationSec) * 100)) : 0;
    document.getElementById("timerProgress").style.width = `${pct}%`;

    const startBtn = document.getElementById("startBtn");
    if (!timer.running) startBtn.textContent = "▶ Bắt đầu";
    else if (timer.paused) startBtn.textContent = "▶ Tiếp tục";
    else startBtn.textContent = "⏸ Tạm dừng";

    const lvl = Math.floor(state.stats.xp / 100) + 1;
    const xpInLvl = state.stats.xp % 100;
    document.getElementById("xpLabel").textContent = `⭐ Cấp ${lvl} • ${xpInLvl} / 100 XP`;
    document.getElementById("totalXpLabel").textContent = `${state.stats.xp} XP`;
    document.getElementById("xpFill").style.width = `${xpInLvl}%`;
    document.getElementById("streakPill").textContent = `🔥 ${state.stats.streakDays} ngày`;

    const redeemBtn = document.getElementById("redeemXpBtn");
    if (redeemBtn) {
      const cost = Number(state.settings.xpRedeemCost) || 100;
      const mins = Number(state.settings.xpRedeemMinutes) || 0;
      if (mins <= 0) {
        redeemBtn.classList.add("hidden");
      } else {
        redeemBtn.classList.remove("hidden");
        redeemBtn.textContent = `🎁 Đổi ${cost} XP (+${mins}p)`;
        redeemBtn.disabled = state.stats.xp < cost;
      }
    }

    const usedMin = Math.floor(state.dailyUsage.seconds / 60);
    const lim = state.settings.dailyLimitMinutes;
    document.getElementById("dailyLabel").textContent = lim > 0 ? `⏱ Hôm nay: ${usedMin} / ${lim} phút` : `⏱ Hôm nay: ${usedMin} phút`;
    document.getElementById("dailyLimitBadge").textContent = lim > 0 ? `${Math.max(0, lim - usedMin)}p còn lại` : "Không giới hạn";
    document.getElementById("dailyFill").style.width = lim > 0 ? `${Math.min(100, (state.dailyUsage.seconds / (lim * 60)) * 100)}%` : "0%";

    const chips = [
      `Lớp: ${state.settings.grades.join(", ")}`,
      state.settings.subjects.join(" & "),
      `Mở khóa: ${state.settings.requiredCorrect} câu đúng`,
      state.settings.rewardMinutes > 0 ? `Thưởng: +${state.settings.rewardMinutes}p` : "Không tự đếm lại",
    ];
    document.getElementById("activeConfigChips").innerHTML = chips.map((c) => `<span class="chip">${c}</span>`).join("");

    document.getElementById("statQuestions").textContent = state.questions.length;
    document.getElementById("statUnlocks").textContent = state.stats.unlocks;
    document.getElementById("statCorrect").textContent = state.stats.correctAnswers;
    document.getElementById("statLocks").textContent = state.stats.locks;
  }

  // ---------------- Timer ----------------
  document.querySelectorAll(".preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (timer.running) {
        showToast("Hãy tạm dừng hoặc đặt lại trước khi đổi giờ.");
        return;
      }
      const mins = Number(btn.dataset.preset);
      document.querySelectorAll(".preset-btn").forEach((b) => b.classList.toggle("active", b === btn));
      timer.durationSec = mins * 60;
      timer.remainingSec = mins * 60;
      document.getElementById("timerStatus").textContent = `Đã chọn hẹn giờ ${mins} phút`;
      renderHome();
    });
  });

  function startTicking() {
    clearInterval(timer.intervalId);
    timer.intervalId = setInterval(() => {
      if (!timer.running || timer.paused) return;
      ensureDailyDate();
      timer.remainingSec = Math.max(0, timer.remainingSec - 1);
      state.dailyUsage.seconds += 1;
      if (state.dailyUsage.seconds % 5 === 0) saveState();

      if (state.settings.dailyLimitMinutes > 0 && state.dailyUsage.seconds >= state.settings.dailyLimitMinutes * 60) {
        stopTimer();
        openLockScreen("Đã đạt hạn mức sử dụng trong ngày");
        return;
      }
      if (timer.remainingSec === 0) {
        stopTimer();
        openLockScreen("Hết giờ sử dụng");
        return;
      }
      renderHome();
    }, 1000);
  }

  function stopTimer() {
    clearInterval(timer.intervalId);
    timer.running = false;
    timer.paused = false;
    saveState();
  }

  document.getElementById("startBtn").addEventListener("click", () => {
    if (!timer.running) {
      timer.running = true;
      timer.paused = false;
      document.getElementById("timerStatus").textContent = "Đang đếm ngược thời gian sử dụng...";
      startTicking();
    } else {
      timer.paused = !timer.paused;
      document.getElementById("timerStatus").textContent = timer.paused ? "Đang tạm dừng" : "Đang đếm ngược thời gian sử dụng...";
    }
    renderHome();
  });

  document.getElementById("resetBtn").addEventListener("click", () => {
    const doReset = () => {
      stopTimer();
      timer.durationSec = state.settings.timerMinutes * 60;
      timer.remainingSec = timer.durationSec;
      document.getElementById("timerStatus").textContent = "Sẵn sàng bắt đầu phiên sử dụng";
      renderHome();
    };
    if (timer.running) {
      promptPin("Xác nhận đặt lại giờ", "Nhập mã PIN phụ huynh để đặt lại đồng hồ đang chạy:", doReset);
    } else {
      doReset();
    }
  });

  document.getElementById("lockNowBtn").addEventListener("click", () => {
    stopTimer();
    openLockScreen("Khóa thủ công");
  });

  document.getElementById("earnMinutesBtn").addEventListener("click", () => {
    const savedSec = timer.running ? timer.remainingSec : 0;
    stopTimer();
    openLockScreen("Làm bài tập kiếm thêm phút", false, savedSec);
  });

  document.getElementById("redeemXpBtn").addEventListener("click", () => {
    const cost = Number(state.settings.xpRedeemCost) || 100;
    const mins = Number(state.settings.xpRedeemMinutes) || 0;
    if (mins <= 0) {
      showToast("Phụ huynh đang tắt tính năng đổi XP.");
      return;
    }
    if (state.stats.xp < cost) {
      showToast(`Cần ${cost} XP để đổi +${mins} phút (hiện có ${state.stats.xp} XP).`);
      return;
    }
    state.stats.xp -= cost;
    const extraSec = mins * 60;
    if (!timer.running) {
      timer.durationSec = extraSec;
      timer.remainingSec = extraSec;
      timer.running = true;
      timer.paused = false;
      startTicking();
    } else {
      timer.remainingSec += extraSec;
      timer.durationSec = Math.max(timer.durationSec, timer.remainingSec);
    }
    addLog("Đổi XP lấy thời gian", `Đổi ${cost} XP lấy +${mins} phút`);
    saveState();
    renderHome();
    document.getElementById("timerStatus").textContent = `Đã đổi ${cost} XP lấy +${mins} phút!`;
    showToast(`🎁 Đã đổi ${cost} XP lấy +${mins} phút dùng máy!`);
  });

  // ---------------- Fullscreen Lock Screen ----------------
  function refillQuizPool() {
    let pool = state.questions.filter(
      (q) => state.settings.grades.includes(Number(q.grade)) && state.settings.subjects.includes(q.subject)
    );
    if (pool.length === 0) pool = [...state.questions];
    // Fisher-Yates shuffle
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    quiz.pool = pool;
  }

  function updateLockProgress() {
    const req = state.settings.requiredCorrect;
    const reward = Number(state.settings.rewardMinutes) || 0;
    const earnedMin = quiz.roundsCompleted * reward;
    const extra = quiz.roundsCompleted > 0 ? ` • Đã tích lũy: +${earnedMin} phút (${quiz.roundsCompleted} vòng)` : "";
    document.getElementById("lockProgressText").textContent = `Tiến độ vòng này: ${quiz.roundCorrect} / ${req} câu đúng${extra}`;
    document.getElementById("lockProgressBar").style.width = `${Math.min(100, (quiz.roundCorrect / req) * 100)}%`;
  }

  function loadNextQuestion() {
    if (quiz.pool.length === 0) refillQuizPool();
    const q = quiz.pool.pop();
    quiz.current = q;
    quiz.selectedOption = "";
    quiz.awaitingNext = false;

    document.getElementById("quizMetaBadge").textContent = `${q.subject} • Lớp ${q.grade}`;
    document.getElementById("quizTypeBadge").textContent = q.q_type === "multiple_choice" ? "Trắc nghiệm" : "Điền đáp án";
    document.getElementById("quizQuestion").textContent = q.question;
    document.getElementById("quizFeedback").className = "feedback-box hidden";
    const contBtn = document.getElementById("quizContinueBtn");
    if (contBtn) contBtn.classList.add("hidden");

    const btn = document.getElementById("quizActionBtn");
    btn.disabled = false;
    btn.textContent = "Kiểm tra đáp án";

    const optWrap = document.getElementById("quizOptions");
    const blankWrap = document.getElementById("quizBlankWrap");
    if (q.q_type === "multiple_choice") {
      blankWrap.classList.add("hidden");
      optWrap.classList.remove("hidden");
      optWrap.innerHTML = "";
      ["A", "B", "C", "D"].forEach((letter, idx) => {
        if (!q.options || !q.options[idx]) return;
        const b = document.createElement("button");
        b.className = "option-btn";
        b.textContent = q.options[idx];
        b.onclick = () => {
          if (quiz.awaitingNext) return;
          quiz.selectedOption = letter;
          optWrap.querySelectorAll(".option-btn").forEach((el) => el.classList.toggle("selected", el === b));
        };
        optWrap.appendChild(b);
      });
    } else {
      optWrap.classList.add("hidden");
      blankWrap.classList.remove("hidden");
      const inp = document.getElementById("quizBlankInput");
      inp.value = "";
      inp.disabled = false;
      setTimeout(() => inp.focus(), 100);
    }
  }

  function notifyNativeLock(locked, reason = "") {
    try {
      if (window.StudyLockNative && typeof window.StudyLockNative.setLockState === "function") {
        window.StudyLockNative.setLockState(Boolean(locked), String(reason || ""));
      }
    } catch {}
  }

  function openLockScreen(reason, restored = false, savedRemainingSec = 0) {
    quiz.open = true;
    quiz.correct = restored && state.activeLock ? Number(state.activeLock.correct || 0) : 0;
    quiz.attempts = restored && state.activeLock ? Number(state.activeLock.attempts || 0) : 0;
    quiz.roundsCompleted = restored && state.activeLock ? Number(state.activeLock.roundsCompleted || 0) : 0;
    quiz.roundCorrect = restored && state.activeLock ? Number(state.activeLock.roundCorrect || 0) : 0;
    quiz.savedRemainingSec = restored && state.activeLock ? Number(state.activeLock.savedRemainingSec || 0) : Number(savedRemainingSec || 0);
    quiz.consecutiveWrong = 0;
    clearInterval(quiz.cooldownId);
    refillQuizPool();

    state.activeLock = {
      locked: true,
      reason: String(reason || "Khóa màn hình"),
      correct: quiz.correct,
      attempts: quiz.attempts,
      roundsCompleted: quiz.roundsCompleted,
      roundCorrect: quiz.roundCorrect,
      savedRemainingSec: quiz.savedRemainingSec,
    };

    if (!restored) {
      state.stats.locks += 1;
      addLog("Khóa màn hình", state.activeLock.reason);
    }
    saveState();
    notifyNativeLock(true, state.activeLock.reason);

    document.getElementById("lockReasonText").textContent = `Lý do: ${state.activeLock.reason} • Trả lời đúng ${state.settings.requiredCorrect} câu / vòng để mở khóa.`;
    updateLockProgress();
    loadNextQuestion();
    document.getElementById("lockOverlay").classList.add("open");
    renderHome();
  }

  function finishUnlock(mode) {
    clearInterval(quiz.cooldownId);
    quiz.open = false;
    const savedSec = Number(quiz.savedRemainingSec || 0);
    state.activeLock = {
      locked: false,
      reason: "",
      correct: 0,
      attempts: 0,
      roundsCompleted: 0,
      roundCorrect: 0,
      savedRemainingSec: 0,
    };
    notifyNativeLock(false, "");
    document.getElementById("lockOverlay").classList.remove("open");

    const completed = mode === "quiz";
    const earnedXp = quiz.correct * 10 + (completed ? 20 : 0);
    state.stats.xp += earnedXp;
    state.stats.correctAnswers += quiz.correct;
    if (completed) state.stats.unlocks += 1;

    if (quiz.correct > 0) {
      const t = todayStr();
      if (state.stats.lastStudyDate !== t) {
        state.stats.streakDays = state.stats.lastStudyDate === yesterdayStr() ? state.stats.streakDays + 1 : 1;
        state.stats.lastStudyDate = t;
      }
    }

    const rewardPerRound = Number(state.settings.rewardMinutes) || 0;
    const totalRounds = completed ? Math.max(1, quiz.roundsCompleted) : 0;
    const earnedMin = completed ? totalRounds * rewardPerRound : 0;
    const totalSec = savedSec + earnedMin * 60;

    addLog(
      completed ? "Mở khóa bằng bài tập" : "Mở khóa khẩn cấp (PIN)",
      completed
        ? `Hoàn thành ${totalRounds} vòng (+${earnedXp} XP${earnedMin > 0 ? `, +${earnedMin}p` : ""})`
        : "Phụ huynh mở khóa khẩn cấp",
      quiz.attempts > 0 ? `${quiz.correct}/${quiz.attempts}` : ""
    );

    if (completed && totalSec > 0) {
      timer.remainingSec = totalSec;
      timer.durationSec = Math.max(totalSec, state.settings.timerMinutes * 60);
      timer.running = true;
      timer.paused = false;
      startTicking();
      document.getElementById("timerStatus").textContent = `Tuyệt vời! +${earnedXp} XP • Cộng thêm ${earnedMin} phút (${totalRounds} vòng)`;
      showToast(`🎉 +${earnedXp} XP! Đã cộng ${earnedMin} phút (${totalRounds} vòng)`);
    } else if (!completed && savedSec > 0) {
      timer.remainingSec = savedSec;
      timer.durationSec = Math.max(savedSec, state.settings.timerMinutes * 60);
      timer.running = true;
      timer.paused = false;
      startTicking();
      document.getElementById("timerStatus").textContent = "Đã mở khóa bởi phụ huynh";
      showToast("Đã mở khóa khẩn cấp");
    } else {
      document.getElementById("timerStatus").textContent = completed ? `Đã mở khóa (+${earnedXp} XP)` : "Đã mở khóa bởi phụ huynh";
      showToast(completed ? `Đã mở khóa! +${earnedXp} XP` : "Đã mở khóa khẩn cấp");
    }
    saveState();
    renderHome();
  }

  document.getElementById("quizContinueBtn").addEventListener("click", () => {
    quiz.roundCorrect = 0;
    if (state.activeLock && state.activeLock.locked) {
      state.activeLock.roundCorrect = 0;
      saveState();
    }
    updateLockProgress();
    loadNextQuestion();
  });

  document.getElementById("quizActionBtn").addEventListener("click", () => {
    if (quiz.awaitingNext) {
      if (quiz.roundCorrect >= state.settings.requiredCorrect) finishUnlock("quiz");
      else loadNextQuestion();
      return;
    }
    const q = quiz.current;
    if (!q) return;
    const answer = q.q_type === "multiple_choice" ? quiz.selectedOption : document.getElementById("quizBlankInput").value;
    if (!answer.trim()) {
      showToast("Em hãy chọn hoặc nhập đáp án trước nhé!");
      return;
    }

    quiz.attempts += 1;
    const ok = checkQuestionAnswer(q, answer);
    const fb = document.getElementById("quizFeedback");
    const btn = document.getElementById("quizActionBtn");
    const contBtn = document.getElementById("quizContinueBtn");
    const expl = q.explanation ? `\nGiải thích: ${q.explanation}` : "";
    document.getElementById("quizBlankInput").disabled = true;

    if (ok) {
      quiz.consecutiveWrong = 0;
      quiz.correct += 1;
      quiz.roundCorrect += 1;
      const completedRound = quiz.roundCorrect >= state.settings.requiredCorrect;
      if (completedRound) {
        quiz.roundsCompleted += 1;
      }
      if (state.activeLock && state.activeLock.locked) {
        state.activeLock.correct = quiz.correct;
        state.activeLock.attempts = quiz.attempts;
        state.activeLock.roundsCompleted = quiz.roundsCompleted;
        state.activeLock.roundCorrect = quiz.roundCorrect;
        saveState();
      }
      updateLockProgress();
      fb.className = "feedback-box ok";
      fb.textContent = `Chính xác! +10 XP — Làm tốt lắm!${expl}`;
      if (completedRound) {
        const reward = Number(state.settings.rewardMinutes) || 0;
        contBtn.textContent = reward > 0 ? `➕ Làm tiếp (+${reward} phút nữa)` : "➕ Làm tiếp thêm 1 vòng";
        contBtn.classList.remove("hidden");
        btn.textContent = "Hoàn tất & Mở khóa";
      } else {
        btn.textContent = "Câu tiếp theo →";
      }
    } else {
      if (state.activeLock && state.activeLock.locked) {
        state.activeLock.attempts = quiz.attempts;
        saveState();
      }
      quiz.consecutiveWrong += 1;
      fb.className = "feedback-box err";
      fb.textContent = `Chưa đúng rồi. Đáp án đúng là: ${q.answer}${expl}`;
      if (state.settings.antiSpam && quiz.consecutiveWrong >= 3) {
        quiz.consecutiveWrong = 0;
        quiz.cooldownSec = 10;
        btn.disabled = true;
        btn.textContent = `Đọc kỹ giải thích (${quiz.cooldownSec}s)`;
        clearInterval(quiz.cooldownId);
        quiz.cooldownId = setInterval(() => {
          quiz.cooldownSec -= 1;
          if (quiz.cooldownSec <= 0) {
            clearInterval(quiz.cooldownId);
            btn.disabled = false;
            btn.textContent = "Thử câu khác →";
          } else {
            btn.textContent = `Đọc kỹ giải thích (${quiz.cooldownSec}s)`;
          }
        }, 1000);
      } else {
        btn.textContent = "Thử câu khác →";
      }
    }
    quiz.awaitingNext = true;
  });

  document.getElementById("quizBlankInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") document.getElementById("quizActionBtn").click();
  });

  document.getElementById("emergencyUnlockBtn").addEventListener("click", () => {
    promptPin("Mở khóa khẩn cấp", "Phụ huynh nhập mã PIN để mở khóa ngay:", () => finishUnlock("emergency"));
  });

  // ---------------- Question Bank ----------------
  function renderQuestionBank() {
    const search = normalize(document.getElementById("searchInput").value);
    const grade = document.getElementById("filterGrade").value;
    const subject = document.getElementById("filterSubject").value;
    const list = state.questions.filter((q) => {
      if (grade && String(q.grade) !== grade) return false;
      if (subject && q.subject !== subject) return false;
      if (search && !normalize(q.question).includes(search) && !normalize(q.answer).includes(search)) return false;
      return true;
    });

    const wrap = document.getElementById("questionList");
    if (list.length === 0) {
      wrap.innerHTML = `<div class="card muted" style="text-align:center;">Không tìm thấy câu hỏi phù hợp.</div>`;
      return;
    }
    const visible = list.slice(0, bankVisibleCount);
    const remaining = list.length - visible.length;
    const summaryHtml = `<div class="muted" style="margin-bottom:8px;text-align:right;">Hiển thị <b>${visible.length}</b> / <b>${list.length}</b> câu hỏi</div>`;
    const itemsHtml = visible
      .map(
        (q) => `
      <div class="q-item">
        <div class="q-meta">
          <span class="chip">${q.subject} • Lớp ${q.grade}</span>
          <span class="chip" style="background:#f1f5f9;color:#334155;border-color:#cbd5e1;">${q.q_type === "multiple_choice" ? "Trắc nghiệm" : "Điền đáp án"}</span>
          <span class="muted" style="margin-left:auto;">Đáp án: <b>${q.answer}</b></span>
        </div>
        <div class="q-text">${q.question}</div>
        ${
          parentUnlocked
            ? `<div class="row-inline" style="justify-content:flex-end;margin-top:6px;">
                <button class="btn btn-sm" data-edit="${q.id}">Sửa</button>
                <button class="btn btn-danger btn-sm" data-del="${q.id}">Xóa</button>
              </div>`
            : ""
        }
      </div>`
      )
      .join("");
    const loadMoreHtml =
      remaining > 0
        ? `<button class="btn btn-full" id="loadMoreQuestionsBtn" style="margin-top:10px;">Xem thêm (+${Math.min(BANK_PAGE_SIZE, remaining)} câu • còn ${remaining} câu)</button>`
        : "";
    wrap.innerHTML = summaryHtml + itemsHtml + loadMoreHtml;

    const loadMoreBtn = document.getElementById("loadMoreQuestionsBtn");
    if (loadMoreBtn) {
      loadMoreBtn.onclick = () => {
        bankVisibleCount += BANK_PAGE_SIZE;
        renderQuestionBank();
      };
    }

    wrap.querySelectorAll("[data-del]").forEach((btn) => {
      btn.onclick = () => {
        const id = Number(btn.dataset.del);
        state.questions = state.questions.filter((q) => q.id !== id);
        saveState();
        renderQuestionBank();
        renderHome();
        showToast("Đã xóa câu hỏi");
      };
    });
    wrap.querySelectorAll("[data-edit]").forEach((btn) => {
      btn.onclick = () => {
        const id = Number(btn.dataset.edit);
        const q = state.questions.find((item) => item.id === id);
        if (q) openQuestionModal(q);
      };
    });
  }

  function openQuestionModal(existing = null) {
    if (!parentUnlocked) {
      promptPin("Yêu cầu quyền Phụ huynh", "Nhập mã PIN để thêm hoặc sửa câu hỏi:", () => {
        parentUnlocked = true;
        openQuestionModal(existing);
      });
      return;
    }
    const isMc = existing ? existing.q_type === "multiple_choice" : true;
    const opts = existing && Array.isArray(existing.options) ? existing.options : ["", "", "", ""];
    modalCard.innerHTML = `
      <div class="section-title">${existing ? "Sửa câu hỏi" : "Thêm câu hỏi mới"}</div>
      <div class="row-inline">
        <div class="field" style="flex:1;"><label>Khối lớp</label>
          <select id="qGrade">${GRADES.map((g) => `<option value="${g}" ${existing && existing.grade === g ? "selected" : ""}>Lớp ${g}</option>`).join("")}</select>
        </div>
        <div class="field" style="flex:1;"><label>Môn học</label>
          <select id="qSubject">${SUBJECTS.map((s) => `<option value="${s}" ${existing && existing.subject === s ? "selected" : ""}>${s}</option>`).join("")}</select>
        </div>
      </div>
      <div class="field"><label>Dạng câu hỏi</label>
        <select id="qType">
          <option value="multiple_choice" ${isMc ? "selected" : ""}>Trắc nghiệm (A/B/C/D)</option>
          <option value="fill_blank" ${!isMc ? "selected" : ""}>Điền đáp án</option>
        </select>
      </div>
      <div class="field"><label>Nội dung câu hỏi</label>
        <textarea id="qText">${existing ? existing.question : ""}</textarea>
      </div>
      <div id="qMcWrap" class="${isMc ? "" : "hidden"}">
        <div class="field"><label>Lựa chọn A</label><input type="text" id="qOptA" value="${(opts[0] || "").replace(/^A\.\s*/i, "")}" /></div>
        <div class="field"><label>Lựa chọn B</label><input type="text" id="qOptB" value="${(opts[1] || "").replace(/^B\.\s*/i, "")}" /></div>
        <div class="field"><label>Lựa chọn C</label><input type="text" id="qOptC" value="${(opts[2] || "").replace(/^C\.\s*/i, "")}" /></div>
        <div class="field"><label>Lựa chọn D</label><input type="text" id="qOptD" value="${(opts[3] || "").replace(/^D\.\s*/i, "")}" /></div>
      </div>
      <div class="field"><label>Đáp án đúng (A/B/C/D hoặc chữ/số)</label>
        <input type="text" id="qAnswer" value="${existing ? existing.answer : ""}" />
      </div>
      <div class="field"><label>Giải thích (tùy chọn)</label>
        <input type="text" id="qExpl" value="${existing ? existing.explanation || "" : ""}" />
      </div>
      <div class="row-inline" style="justify-content:flex-end;">
        <button class="btn btn-sm" id="qCancel">Hủy</button>
        <button class="btn btn-primary btn-sm" id="qSave">Lưu câu hỏi</button>
      </div>
    `;
    modalBackdrop.classList.add("open");

    document.getElementById("qType").onchange = (e) => {
      document.getElementById("qMcWrap").classList.toggle("hidden", e.target.value !== "multiple_choice");
    };
    document.getElementById("qCancel").onclick = closeModal;
    document.getElementById("qSave").onclick = () => {
      const q_type = document.getElementById("qType").value;
      const question = document.getElementById("qText").value.trim();
      const answer = document.getElementById("qAnswer").value.trim();
      if (!question || !answer) {
        showToast("Vui lòng nhập đầy đủ câu hỏi và đáp án.");
        return;
      }
      const options =
        q_type === "multiple_choice"
          ? [
              "A. " + document.getElementById("qOptA").value.trim(),
              "B. " + document.getElementById("qOptB").value.trim(),
              "C. " + document.getElementById("qOptC").value.trim(),
              "D. " + document.getElementById("qOptD").value.trim(),
            ]
          : [];
      const item = {
        id: existing ? existing.id : Date.now(),
        grade: Number(document.getElementById("qGrade").value),
        subject: document.getElementById("qSubject").value,
        q_type,
        question,
        options,
        answer: q_type === "multiple_choice" ? answer.slice(0, 1).toUpperCase() : answer,
        explanation: document.getElementById("qExpl").value.trim(),
      };
      if (existing) {
        const idx = state.questions.findIndex((x) => x.id === existing.id);
        if (idx >= 0) state.questions[idx] = item;
      } else {
        state.questions.unshift(item);
      }
      saveState();
      closeModal();
      renderQuestionBank();
      renderHome();
      showToast(existing ? "Đã cập nhật câu hỏi" : "Đã thêm câu hỏi mới");
    };
  }

  const resetBankAndRender = () => {
    bankVisibleCount = BANK_PAGE_SIZE;
    renderQuestionBank();
  };
  document.getElementById("addQuestionBtn").onclick = () => openQuestionModal(null);
  document.getElementById("searchInput").oninput = resetBankAndRender;
  document.getElementById("filterGrade").onchange = resetBankAndRender;
  document.getElementById("filterSubject").onchange = resetBankAndRender;

  document.getElementById("exportJsonBtn").onclick = () => {
    const blob = new Blob([JSON.stringify(state.questions, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "studylock_questions.json";
    a.click();
    showToast(`Đã xuất ${state.questions.length} câu hỏi`);
  };

  document.getElementById("importJsonBtn").onclick = () => {
    document.getElementById("importFileInput").click();
  };

  document.getElementById("importFileInput").onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const arr = JSON.parse(String(reader.result));
        if (!Array.isArray(arr)) throw new Error("Cần mảng JSON");
        const existingKeys = new Set(state.questions.map((q) => `${q.grade}|${q.subject}|${normalize(q.question)}`));
        let added = 0;
        arr.forEach((raw) => {
          if (!raw.question || !raw.answer || !GRADES.includes(Number(raw.grade))) return;
          const k = `${Number(raw.grade)}|${raw.subject}|${normalize(raw.question)}`;
          if (existingKeys.has(k)) return;
          state.questions.push({
            id: Date.now() + added,
            grade: Number(raw.grade),
            subject: SUBJECTS.includes(raw.subject) ? raw.subject : "Toán",
            q_type: raw.q_type === "fill_blank" ? "fill_blank" : "multiple_choice",
            question: String(raw.question),
            options: Array.isArray(raw.options) ? raw.options : [],
            answer: String(raw.answer),
            explanation: String(raw.explanation || ""),
          });
          existingKeys.add(k);
          added += 1;
        });
        saveState();
        renderQuestionBank();
        renderHome();
        showToast(`Đã nhập thêm ${added} câu hỏi mới`);
      } catch {
        showToast("File JSON không hợp lệ");
      }
      e.target.value = "";
    };
    reader.readAsText(file);
  };

  // ---------------- Logs ----------------
  function renderLogs() {
    const el = document.getElementById("logList");
    if (state.logs.length === 0) {
      el.innerHTML = `<div class="muted">Chưa có lịch sử hoạt động.</div>`;
      return;
    }
    el.innerHTML = state.logs
      .map(
        (l) => `
      <div class="log-item">
        <div>
          <div style="font-weight:700;">${l.type}</div>
          <div class="muted">${l.detail} • ${l.time}</div>
        </div>
        <div style="font-weight:700;color:#1d4ed8;white-space:nowrap;">${l.scoreText || ""}</div>
      </div>`
      )
      .join("");
  }

  document.getElementById("resetUsageBtn").onclick = () => {
    promptPin("Đặt lại thời gian hôm nay", "Nhập mã PIN phụ huynh để đặt lại bộ đếm hôm nay:", () => {
      state.dailyUsage.seconds = 0;
      state.dailyUsage.date = todayStr();
      saveState();
      renderHome();
      showToast("Đã đặt lại thời gian hôm nay");
    });
  };

  // ---------------- Real-time Multi-Schedule ----------------
  const WEEKDAY_ORDER = [
    { d: 1, name: "T2" },
    { d: 2, name: "T3" },
    { d: 3, name: "T4" },
    { d: 4, name: "T5" },
    { d: 5, name: "T6" },
    { d: 6, name: "T7" },
    { d: 0, name: "CN" },
  ];

  function nowHHMM(dateObj) {
    return `${String(dateObj.getHours()).padStart(2, "0")}:${String(dateObj.getMinutes()).padStart(2, "0")}`;
  }

  function nowHHMMSS(dateObj) {
    return `${nowHHMM(dateObj)}:${String(dateObj.getSeconds()).padStart(2, "0")}`;
  }

  function formatDays(days) {
    const uniq = Array.from(new Set((days || []).map(Number))).sort((a, b) => a - b);
    if (uniq.length === 7) return "Hàng ngày";
    const key = uniq.join(",");
    if (key === "1,2,3,4,5") return "T2 – T6";
    if (key === "0,6") return "Cuối tuần";
    const map = { 0: "CN", 1: "T2", 2: "T3", 3: "T4", 4: "T5", 5: "T6", 6: "T7" };
    return uniq.map((d) => map[d]).filter(Boolean).join(", ") || "Chưa chọn";
  }

  function isRuleActiveAt(rule, dateObj) {
    if (!rule || !rule.enabled) return false;
    if (!Array.isArray(rule.days) || !rule.days.includes(dateObj.getDay())) return false;
    const hm = nowHHMM(dateObj);
    if (rule.start <= rule.end) {
      return hm >= rule.start && hm <= rule.end;
    }
    // Khung giờ qua nửa đêm (vd: 22:00 - 06:00)
    return hm >= rule.start || hm <= rule.end;
  }

  function getActiveSchedule(dateObj = new Date()) {
    if (!state.settings.scheduleEnabled) return null;
    const rules = Array.isArray(state.settings.schedules) ? state.settings.schedules : [];
    return rules.find((r) => isRuleActiveAt(r, dateObj)) || null;
  }

  function updateLiveClockAndSchedules() {
    const now = new Date();
    const clockEl = document.getElementById("liveClockBadge");
    if (clockEl) clockEl.textContent = nowHHMMSS(now);

    const statusEl = document.getElementById("scheduleStatusText");
    const rules = Array.isArray(state.settings.schedules) ? state.settings.schedules : [];
    const activeRule = getActiveSchedule(now);

    if (statusEl) {
      if (!state.settings.scheduleEnabled) {
        statusEl.textContent = `Đang tắt • Đã lưu ${rules.length} khung giờ`;
      } else if (activeRule) {
        statusEl.textContent = `🔴 Đang trong khung khóa: ${activeRule.label} (${activeRule.start}–${activeRule.end})`;
      } else {
        const enabledCount = rules.filter((r) => r.enabled).length;
        statusEl.textContent = `🟢 Đang bật • Theo dõi ${enabledCount} khung giờ theo thời gian thực`;
      }
    }

    if (activeRule && !quiz.open) {
      const trigKey = `${activeRule.id}:${todayStr()}:${activeRule.start}-${activeRule.end}`;
      state.triggeredScheduleKeys = state.triggeredScheduleKeys || {};
      if (!state.triggeredScheduleKeys[trigKey]) {
        state.triggeredScheduleKeys[trigKey] = true;
        saveState();
        stopTimer();
        openLockScreen(`Theo lịch: ${activeRule.label} (${activeRule.start}–${activeRule.end})`);
      }
    }
  }

  function renderScheduleEditor() {
    const master = document.getElementById("cfgScheduleEnabled");
    const listWrap = document.getElementById("scheduleListWrap");
    const countChip = document.getElementById("scheduleCountChip");
    const picker = document.getElementById("schedDaysPicker");
    if (!master || !listWrap || !picker) return;

    master.checked = Boolean(state.settings.scheduleEnabled);
    if (!picker.dataset.ready) {
      picker.innerHTML = WEEKDAY_ORDER.map(
        (item) =>
          `<button class="chip toggle ${item.d >= 1 && item.d <= 5 ? "selected" : ""}" data-day="${item.d}">${item.name}</button>`
      ).join("");
      picker.querySelectorAll("[data-day]").forEach((btn) => {
        btn.onclick = () => btn.classList.toggle("selected");
      });
      picker.dataset.ready = "1";
    }

    const rules = Array.isArray(state.settings.schedules) ? state.settings.schedules : [];
    countChip.textContent = `${rules.length} khung giờ`;

    if (rules.length === 0) {
      listWrap.innerHTML = `<div class="muted">Chưa có khung giờ nào. Thêm ở trên để khóa tự động theo thời gian thực.</div>`;
      return;
    }

    const now = new Date();
    listWrap.innerHTML = rules
      .map((r) => {
        const activeNow = state.settings.scheduleEnabled && isRuleActiveAt(r, now);
        return `
        <div class="sched-item ${activeNow ? "active-now" : ""}">
          <div class="row-between">
            <div style="font-weight:700;">${r.label} ${activeNow ? '<span class="chip" style="padding:2px 8px;font-size:10px;background:#dbeafe;">Đang đến giờ</span>' : ""}</div>
            <div class="row-inline">
              <button class="btn btn-sm" data-sched-toggle="${r.id}">${r.enabled ? "Đang bật" : "Đang tắt"}</button>
              <button class="btn btn-danger btn-sm" data-sched-del="${r.id}">Xóa</button>
            </div>
          </div>
          <div class="muted" style="margin-top:4px;">🕒 <b>${r.start} – ${r.end}</b> • ${formatDays(r.days)}</div>
        </div>`;
      })
      .join("");

    listWrap.querySelectorAll("[data-sched-toggle]").forEach((btn) => {
      btn.onclick = () => {
        const id = Number(btn.dataset.schedToggle);
        const r = state.settings.schedules.find((x) => x.id === id);
        if (!r) return;
        r.enabled = !r.enabled;
        saveState();
        renderScheduleEditor();
        updateLiveClockAndSchedules();
      };
    });

    listWrap.querySelectorAll("[data-sched-del]").forEach((btn) => {
      btn.onclick = () => {
        const id = Number(btn.dataset.schedDel);
        state.settings.schedules = state.settings.schedules.filter((x) => x.id !== id);
        saveState();
        renderScheduleEditor();
        updateLiveClockAndSchedules();
        showToast("Đã xóa khung giờ khóa");
      };
    });
  }

  // ---------------- Parent Mode ----------------
  function renderParentSettings() {
    document.getElementById("parentLockedCard").classList.toggle("hidden", parentUnlocked);
    document.getElementById("parentSettingsPanel").classList.toggle("hidden", !parentUnlocked);
    if (!parentUnlocked) return;

    document.getElementById("cfgTimer").value = String(state.settings.timerMinutes);
    document.getElementById("cfgRequired").value = String(state.settings.requiredCorrect);
    document.getElementById("cfgReward").value = String(state.settings.rewardMinutes);
    document.getElementById("cfgXpCost").value = String(state.settings.xpRedeemCost ?? 100);
    document.getElementById("cfgXpMinutes").value = String(state.settings.xpRedeemMinutes ?? 5);
    document.getElementById("cfgDailyLimit").value = String(state.settings.dailyLimitMinutes);
    document.getElementById("cfgAntiSpam").checked = Boolean(state.settings.antiSpam);

    const gWrap = document.getElementById("cfgGrades");
    gWrap.innerHTML = GRADES.map(
      (g) => `<button class="chip toggle ${state.settings.grades.includes(g) ? "selected" : ""}" data-g="${g}">Lớp ${g}</button>`
    ).join("");
    gWrap.querySelectorAll("[data-g]").forEach((b) => {
      b.onclick = () => b.classList.toggle("selected");
    });

    const sWrap = document.getElementById("cfgSubjects");
    sWrap.innerHTML = SUBJECTS.map(
      (s) => `<button class="chip toggle ${state.settings.subjects.includes(s) ? "selected" : ""}" data-s="${s}">${s}</button>`
    ).join("");
    sWrap.querySelectorAll("[data-s]").forEach((b) => {
      b.onclick = () => b.classList.toggle("selected");
    });

    renderScheduleEditor();
  }

  document.getElementById("homeScheduleCard").onclick = () => {
    const parentTabBtn = document.querySelector('.nav-btn[data-tab="parent"]');
    if (parentTabBtn) parentTabBtn.click();
    setTimeout(() => {
      if (parentUnlocked) {
        document.getElementById("parentScheduleCard")?.scrollIntoView({ behavior: "smooth", block: "start" });
      } else {
        document.getElementById("parentPinGateInput")?.focus();
        showToast("Nhập mã PIN phụ huynh (1234) để chỉnh lịch khóa");
      }
    }, 80);
  };

  document.querySelectorAll("#schedPresets [data-p-start]").forEach((btn) => {
    btn.onclick = () => {
      const label = btn.dataset.pLabel || "Khung giờ học";
      const start = btn.dataset.pStart;
      const end = btn.dataset.pEnd;
      const selectedDays = Array.from(document.querySelectorAll("#schedDaysPicker .selected")).map((el) =>
        Number(el.dataset.day)
      );
      const days = selectedDays.length > 0 ? selectedDays : [0, 1, 2, 3, 4, 5, 6];
      if (!Array.isArray(state.settings.schedules)) state.settings.schedules = [];
      const dup = state.settings.schedules.some((r) => r.start === start && r.end === end);
      if (dup) {
        showToast(`Khung ${start}–${end} đã có sẵn trong danh sách`);
        return;
      }
      state.settings.schedules.push({ id: Date.now(), label, start, end, days, enabled: true });
      state.settings.scheduleEnabled = true;
      saveState();
      renderScheduleEditor();
      updateLiveClockAndSchedules();
      showToast(`Đã thêm & bật: ${label} (${start}–${end})`);
    };
  });

  document.getElementById("cfgScheduleEnabled").onchange = (e) => {
    state.settings.scheduleEnabled = Boolean(e.target.checked);
    saveState();
    renderScheduleEditor();
    updateLiveClockAndSchedules();
    showToast(state.settings.scheduleEnabled ? "Đã bật lịch khóa thời gian thực" : "Đã tắt lịch khóa thời gian thực");
  };

  document.getElementById("addScheduleBtn").onclick = () => {
    const label = document.getElementById("schedLabelInput").value.trim() || "Khung giờ học";
    const start = document.getElementById("schedStartInput").value;
    const end = document.getElementById("schedEndInput").value;
    const days = Array.from(document.querySelectorAll("#schedDaysPicker .selected")).map((el) =>
      Number(el.dataset.day)
    );
    if (!start || !end) {
      showToast("Vui lòng chọn đủ giờ bắt đầu và kết thúc.");
      return;
    }
    if (days.length === 0) {
      showToast("Vui lòng chọn ít nhất 1 ngày trong tuần.");
      return;
    }
    if (!Array.isArray(state.settings.schedules)) state.settings.schedules = [];
    const newRule = {
      id: Date.now(),
      label,
      start,
      end,
      days,
      enabled: true,
    };
    state.settings.schedules.push(newRule);
    document.getElementById("schedLabelInput").value = "";
    saveState();
    renderScheduleEditor();
    updateLiveClockAndSchedules();
    showToast(`Đã thêm khung giờ: ${label} (${start}–${end})`);
  };

  document.getElementById("unlockParentBtn").onclick = async () => {
    const val = document.getElementById("parentPinGateInput").value;
    const h = await sha256(val);
    if (h === state.pinHash) {
      parentUnlocked = true;
      document.getElementById("parentPinGateInput").value = "";
      renderParentSettings();
      renderQuestionBank();
      showToast("Đã mở Chế độ Phụ huynh");
    } else {
      showToast("Mã PIN không chính xác");
    }
  };

  document.getElementById("lockParentBtn").onclick = () => {
    parentUnlocked = false;
    renderParentSettings();
    renderQuestionBank();
  };

  document.getElementById("saveSettingsBtn").onclick = () => {
    const grades = Array.from(document.querySelectorAll("#cfgGrades .selected")).map((el) => Number(el.dataset.g));
    const subjects = Array.from(document.querySelectorAll("#cfgSubjects .selected")).map((el) => el.dataset.s);
    if (grades.length === 0 || subjects.length === 0) {
      showToast("Chọn ít nhất 1 khối lớp và 1 môn học.");
      return;
    }
    state.settings.timerMinutes = Number(document.getElementById("cfgTimer").value);
    state.settings.requiredCorrect = Math.max(1, Math.min(50, Number(document.getElementById("cfgRequired").value) || 3));
    state.settings.rewardMinutes = Number(document.getElementById("cfgReward").value);
    state.settings.xpRedeemCost = Math.max(10, Math.min(1000, Number(document.getElementById("cfgXpCost").value) || 100));
    state.settings.xpRedeemMinutes = Math.max(0, Math.min(120, Number(document.getElementById("cfgXpMinutes").value) || 0));
    state.settings.dailyLimitMinutes = Number(document.getElementById("cfgDailyLimit").value);
    state.settings.antiSpam = document.getElementById("cfgAntiSpam").checked;
    state.settings.grades = grades;
    state.settings.subjects = subjects;

    if (!timer.running) {
      timer.durationSec = state.settings.timerMinutes * 60;
      timer.remainingSec = timer.durationSec;
    }
    saveState();
    renderHome();
    showToast("Đã lưu cài đặt");
  };

  document.getElementById("changePinBtn").onclick = async () => {
    const p1 = document.getElementById("newPinInput").value.trim();
    const p2 = document.getElementById("confirmPinInput").value.trim();
    if (!/^\d{4,8}$/.test(p1)) {
      showToast("Mã PIN mới phải gồm 4–8 chữ số.");
      return;
    }
    if (p1 !== p2) {
      showToast("Hai mã PIN không trùng khớp.");
      return;
    }
    state.pinHash = await sha256(p1);
    saveState();
    document.getElementById("newPinInput").value = "";
    document.getElementById("confirmPinInput").value = "";
    addLog("Đổi mã PIN", "Phụ huynh đã cập nhật mã PIN mới");
    showToast("Đã đổi mã PIN thành công");
  };

  function refreshPermissionStatus() {
    try {
      if (!window.StudyLockNative?.getPermissionStatus) return;
      const st = JSON.parse(window.StudyLockNative.getPermissionStatus());
      const a = document.getElementById("statusAccess");
      const o = document.getElementById("statusOverlay");
      const b = document.getElementById("statusBattery");
      if (a) a.textContent = st.accessibility ? " • ✅" : " • ❌";
      if (o) o.textContent = st.overlay ? " • ✅" : " • ❌";
      if (b) b.textContent = st.battery ? " • ✅" : " • ❌";
    } catch {}
  }

  document.getElementById("permAccessibilityBtn").onclick = () => {
    if (window.StudyLockNative?.openAccessibilitySettings) {
      window.StudyLockNative.openAccessibilitySettings();
    } else {
      showToast("Tính năng này chỉ có trên bản cài đặt Android .apk");
    }
  };
  document.getElementById("permOverlayBtn").onclick = () => {
    if (window.StudyLockNative?.openOverlaySettings) {
      window.StudyLockNative.openOverlaySettings();
    } else {
      showToast("Tính năng này chỉ có trên bản cài đặt Android .apk");
    }
  };
  document.getElementById("permBatteryBtn").onclick = () => {
    if (window.StudyLockNative?.openBatterySettings) {
      window.StudyLockNative.openBatterySettings();
    } else {
      showToast("Tính năng này chỉ có trên bản cài đặt Android .apk");
    }
  };
  document.getElementById("permAutostartBtn").onclick = () => {
    if (window.StudyLockNative?.openAutostartSettings) {
      window.StudyLockNative.openAutostartSettings();
    } else {
      showToast("Tính năng này chỉ có trên bản cài đặt Android .apk");
    }
  };
  document.getElementById("pinScreenTipBtn").onclick = () => {
    if (window.StudyLockNative?.startScreenPinning) {
      window.StudyLockNative.startScreenPinning();
    } else {
      showToast("Trên Android: mở Đa nhiệm → giữ biểu tượng StudyLock → Ghim.");
    }
  };

  function upgradeSeedQuestionsIfNeeded() {
    if ((state.seedVersion || 1) >= SEED_VERSION && state.questions.length > 0) return;
    const seed = Array.isArray(window.SEED_QUESTIONS) ? window.SEED_QUESTIONS : [];
    const existingKeys = new Set(
      state.questions.map((q) => `${q.grade}|${q.subject}|${normalize(q.question)}`)
    );
    let maxId = state.questions.reduce((m, q) => Math.max(m, Number(q.id) || 0), 0);
    let added = 0;
    seed.forEach((raw) => {
      const k = `${Number(raw.grade)}|${raw.subject}|${normalize(raw.question)}`;
      if (existingKeys.has(k)) return;
      maxId += 1;
      existingKeys.add(k);
      state.questions.push({ ...raw, id: maxId });
      added += 1;
    });
    state.seedVersion = SEED_VERSION;
    saveState();
    if (added > 0) {
      showToast(`Đã cập nhật thêm ${added} câu hỏi mới (tổng ${state.questions.length} câu)!`);
    }
  }

  // ---------------- Init ----------------
  async function init() {
    if (!state.pinHash) {
      state.pinHash = await sha256(DEFAULT_PIN);
      saveState();
    }
    upgradeSeedQuestionsIfNeeded();
    ensureDailyDate();
    renderHome();
    renderQuestionBank();
    renderLogs();
    refreshPermissionStatus();
    if (state.activeLock && state.activeLock.locked) {
      openLockScreen(state.activeLock.reason || "Đang khóa màn hình", true);
    } else {
      notifyNativeLock(false, "");
    }
    updateLiveClockAndSchedules();
    setInterval(updateLiveClockAndSchedules, 1000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        updateLiveClockAndSchedules();
        refreshPermissionStatus();
      }
    });
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  init();
})();
