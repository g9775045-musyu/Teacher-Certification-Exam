/**
 * =============================================================================
 * 부산 사립 중등 임용 특강 — DB 없는 경량 실시간 참여 서버 (server.js)
 * -----------------------------------------------------------------------------
 * 1) 외부 라이브러리(npm install) 없이 Node.js 기본 내장 모듈만 사용합니다.
 * 2) 데이터베이스를 사용하지 않고 서버 메모리(RAM)에서만 집계합니다.
 *    → 서버를 종료하거나 강사가 [초기화]를 누르면 모든 응답이 즉시 삭제됩니다.
 * 3) 수강생 개인정보(실명, 학번, 이메일 등)는 수집하지 않습니다.
 * 4) 강사 제어 기능(초기화, 질문 완료 처리, 내보내기)은 SHA-256 해시 PIN으로 보호합니다.
 * =============================================================================
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

// ─── 기본 설정 ───────────────────────────────────────────────────────────────
const PORT = Number(process.env.PORT) || 3000;
// data/ 폴더에서 사용 가능한 학년도 목록 자동 스캔 (최신 연도가 맨 앞)
function getAvailableYears() {
  try {
    return fs.readdirSync(DATA_DIR)
      .filter(f => /^[0-9]{4}\.json$/.test(f))
      .map(f => f.replace('.json', ''))
      .sort((a, b) => Number(b) - Number(a));
  } catch {
    return ['2027'];
  }
}

function getLatestYear() {
  const years = getAvailableYears();
  return process.env.DEFAULT_YEAR || years[0] || '2027';
}

const DEFAULT_YEAR = getLatestYear();
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');

// 강사 PIN (환경변수 ADMIN_PIN이 없으면 서버 시작 시마다 안전한 4자리 숫자 생성)
const RAW_ADMIN_PIN = process.env.ADMIN_PIN || String(crypto.randomInt(1000, 9999));
const ADMIN_PIN_HASH = sha256(RAW_ADMIN_PIN);

// 입장 코드 (수강생이 QR 없이도 직접 입력할 수 있는 4자리 코드)
const ROOM_CODE = process.env.ROOM_CODE || String(crypto.randomInt(1000, 9999));

// ─── 보안 유틸리티 ───────────────────────────────────────────────────────────
function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

// 타이밍 공격을 방지하며 해시값 비교
function verifyAdminPin(pinInput) {
  if (!pinInput || typeof pinInput !== 'string') return false;
  const inputHash = Buffer.from(sha256(pinInput.trim()), 'hex');
  const storedHash = Buffer.from(ADMIN_PIN_HASH, 'hex');
  if (inputHash.length !== storedHash.length) return false;
  return crypto.timingSafeEqual(inputHash, storedHash);
}

// 텍스트 입력값 정제 (앞뒤 공백 정리 + 길이 제한 + 제어문자 제거)
function sanitizeText(value, maxLen = 200) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

// CSV 셀 수식 인젝션(=, +, -, @) 방지 및 따옴표 이스케이프
function escapeCsvCell(value) {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = "'" + str;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

// 간단한 IP 기반 요청 제한 (도배 방지: 10초당 최대 30회)
const rateBucket = new Map();
function isRateLimited(ip) {
  const now = Date.now();
  const windowMs = 10_000;
  const maxReq = 30;
  const entry = rateBucket.get(ip) || { count: 0, start: now };
  if (now - entry.start > windowMs) {
    entry.count = 1;
    entry.start = now;
  } else {
    entry.count += 1;
  }
  rateBucket.set(ip, entry);
  return entry.count > maxReq;
}

// 강사 PIN 브루트포스 방지 (1분간 10회 이상 실패 시 일시 차단)
const adminFailBucket = new Map();
function isAdminLocked(ip) {
  const now = Date.now();
  const entry = adminFailBucket.get(ip);
  if (!entry) return false;
  if (now - entry.start > 60_000) {
    adminFailBucket.delete(ip);
    return false;
  }
  return entry.fails >= 10;
}
function recordAdminFail(ip) {
  const now = Date.now();
  const entry = adminFailBucket.get(ip) || { fails: 0, start: now };
  if (now - entry.start > 60_000) {
    entry.fails = 1;
    entry.start = now;
  } else {
    entry.fails += 1;
  }
  adminFailBucket.set(ip, entry);
}
function clearAdminFail(ip) {
  adminFailBucket.delete(ip);
}

// 입장 코드(ROOM_CODE) 상수 시간 비교
function verifyRoomCode(codeInput) {
  if (!codeInput || typeof codeInput !== 'string') return false;
  const a = Buffer.from(sha256(codeInput.trim()), 'hex');
  const b = Buffer.from(sha256(ROOM_CODE), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// 주기적으로 오래된 Rate Limit 및 실패 기록 정리
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of rateBucket.entries()) {
    if (now - entry.start > 60_000) rateBucket.delete(ip);
  }
  for (const [ip, entry] of adminFailBucket.entries()) {
    if (now - entry.start > 60_000) adminFailBucket.delete(ip);
  }
}, 60_000).unref();

// ─── 인메모리(RAM) 실시간 집계 상태 (DB 없음!) ───────────────────────────────
function createInitialState() {
  return {
    startedAt: new Date().toISOString(),
    currentSlide: 0,
    acceptingResponses: true,
    // OX 퀴즈: q1~q4별 { O: 숫자, X: 숫자 } + 중복 투표 방지용 익명 해시 Set
    ox: {
      q1: { O: 0, X: 0 },
      q2: { O: 0, X: 0 },
      q3: { O: 0, X: 0 },
      q4: { O: 0, X: 0 }
    },
    oxVoters: {
      q1: new Map(), // clientHash -> 'O' | 'X' (재투표 시 값 변경 가능)
      q2: new Map(),
      q3: new Map(),
      q4: new Map()
    },
    // 공고문 급소 7가지 체크 집계 (인덱스 0~6)
    checklistCounts: [0, 0, 0, 0, 0, 0, 0],
    checklistVoters: new Map(), // clientHash -> Array<number>
    // 사전 미니 설문: 나의 지원 방향 고민
    trackPoll: {
      publicOnly: 0,
      simultaneous: 0,
      privateOnly: 0,
      undecided: 0
    },
    trackVoters: new Map(), // clientHash -> key
    // 사립 면접 기출 한 줄 답변 키워드 (최신 60건만 메모리 보관)
    interviewNotes: [],
    // 실시간 익명 Q&A 질문 (최신 100건만 메모리 보관)
    questions: [],
    // 마무리 만족도 설문
    surveyRatings: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
    surveyComments: [],
    surveyVoters: new Set(),
    // 전체 참여자 수 추정 (고유 clientHash)
    uniqueParticipants: new Set()
  };
}

let state = createInitialState();

// 외부로 공개할 안전한 집계 스냅샷 (내부 Set/Map/해시 제거!)
function getPublicSnapshot() {
  const surveyTotal = Object.values(state.surveyRatings).reduce((a, b) => a + b, 0);
  const surveySum = Object.entries(state.surveyRatings).reduce((acc, [score, cnt]) => acc + Number(score) * cnt, 0);
  const surveyAvg = surveyTotal > 0 ? Number((surveySum / surveyTotal).toFixed(2)) : 0;

  return {
    startedAt: state.startedAt,
    year: DEFAULT_YEAR,
    roomCode: ROOM_CODE,
    currentSlide: state.currentSlide,
    acceptingResponses: state.acceptingResponses,
    participantCount: state.uniqueParticipants.size,
    ox: state.ox,
    checklistCounts: state.checklistCounts,
    checklistRespondents: state.checklistVoters.size,
    trackPoll: state.trackPoll,
    interviewNotes: state.interviewNotes.slice(0, 40),
    questions: state.questions.slice(0, 60),
    survey: {
      ratings: state.surveyRatings,
      total: surveyTotal,
      average: surveyAvg,
      comments: state.surveyComments.slice(0, 40)
    }
  };
}

// ─── SSE (실시간 브로드캐스트) 관리 ──────────────────────────────────────────
const sseClients = new Set();

function broadcastSnapshot() {
  const payload = `data: ${JSON.stringify(getPublicSnapshot())}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

// ─── HTTP 헬퍼 함수 ──────────────────────────────────────────────────────────
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
}

function sendJson(res, statusCode, data) {
  setSecurityHeaders(res);
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readJsonBody(req, maxBytes = 16_384) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function serveFileSafe(res, baseDir, relPath) {
  const safePath = path.resolve(baseDir, relPath);
  if (!safePath.startsWith(path.resolve(baseDir) + path.sep) && safePath !== path.resolve(baseDir)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }
  fs.readFile(safePath, (err, content) => {
    if (err) {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }
    const ext = path.extname(safePath).toLowerCase();
    setSecurityHeaders(res);
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
}

function buildCsvReport(yearLabel) {
  const snap = getPublicSnapshot();
  const activeYear = /^[0-9]{4}$/.test(String(yearLabel || '')) ? String(yearLabel) : snap.year;
  const rows = [];
  rows.push(['구분', '항목', '값/응답', '비고']);
  rows.push(['세션정보', '기준 학년도', `${activeYear}학년도`, `시작시각: ${snap.startedAt}`]);
  rows.push(['세션정보', '총 고유 참여자 수', snap.participantCount, '익명 해시 기준(DB 미저장)']);

  // OX 퀴즈
  ['q1', 'q2', 'q3', 'q4'].forEach((qKey, i) => {
    const o = snap.ox[qKey].O;
    const x = snap.ox[qKey].X;
    rows.push(['OX퀴즈', `Q${i + 1}`, `O: ${o}명 / X: ${x}명`, `총 ${o + x}명`]);
  });

  // 지원 방향 미니 설문
  const trackLabels = {
    publicOnly: '공립 단독 준비',
    simultaneous: '공·사립 동시지원 고민',
    privateOnly: '사립 단독 집중',
    undecided: '아직 탐색 중'
  };
  Object.entries(trackLabels).forEach(([k, label]) => {
    rows.push(['지원방향설문', label, `${snap.trackPoll[k]}명`, '']);
  });

  // 공고문 급소 체크
  snap.checklistCounts.forEach((cnt, idx) => {
    rows.push(['공고문급소체크', `${idx + 1}번 항목`, `${cnt}명 선택`, `응답자 ${snap.checklistRespondents}명`]);
  });

  // 면접 한 줄 키워드
  state.interviewNotes.forEach(item => {
    rows.push(['면접한줄답변', item.questionCat || '기출', item.text, item.createdAt]);
  });

  // Q&A 질문
  state.questions.forEach(item => {
    rows.push(['익명질문(Q&A)', item.answered ? '답변완료' : '대기', item.text, item.createdAt]);
  });

  // 만족도 설문
  rows.push(['마무리설문', '평균 만족도', `${snap.survey.average} / 5.0`, `총 ${snap.survey.total}명 응답`]);
  [5, 4, 3, 2, 1].forEach(score => {
    rows.push(['마무리설문', `${score}점`, `${snap.survey.ratings[score]}명`, '']);
  });
  state.surveyComments.forEach(item => {
    rows.push(['마무리소감', `${item.rating}점`, item.comment, item.createdAt]);
  });

  // 엑셀에서 한글 깨짐 방지를 위해 UTF-8 BOM(\uFEFF) 추가
  return '\uFEFF' + rows.map(r => r.map(escapeCsvCell).join(',')).join('\r\n');
}

function getLocalLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return 'localhost';
}

// ─── HTTP 요청 라우터 ────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;
  const method = req.method || 'GET';
  const ip = req.socket.remoteAddress || 'unknown';

  // CORS는 동일 오리진 기본 (외부 무단 전송 차단)
  if (method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // ── 1) 정적 화면 및 데이터 서빙 ──────────────────────────────────────────
  if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    serveFileSafe(res, PUBLIC_DIR, 'index.html');
    return;
  }
  if (method === 'GET' && (pathname === '/join' || pathname === '/join.html')) {
    serveFileSafe(res, PUBLIC_DIR, 'join.html');
    return;
  }
  if (method === 'GET' && pathname.startsWith('/data/')) {
    const fileName = pathname.replace('/data/', '');
    if (!/^[a-zA-Z0-9_-]+\.json$/.test(fileName)) {
      sendJson(res, 400, { error: '잘못된 데이터 파일명입니다.' });
      return;
    }
    serveFileSafe(res, DATA_DIR, fileName);
    return;
  }
  if (method === 'GET' && pathname.startsWith('/public/')) {
    serveFileSafe(res, PUBLIC_DIR, pathname.replace('/public/', ''));
    return;
  }

  // ── 2) 실시간 상태 조회 & SSE 스트림 ─────────────────────────────────────
  if (method === 'GET' && pathname === '/api/state') {
    sendJson(res, 200, getPublicSnapshot());
    return;
  }

  if (method === 'GET' && pathname === '/api/stream') {
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive'
    });
    res.write(`data: ${JSON.stringify(getPublicSnapshot())}\n\n`);
    sseClients.add(res);

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
    return;
  }

  // ── 3) 수강생 참여 API (DB 저장 없음, Rate Limit 적용) ───────────────────
  if (method === 'POST' && pathname.startsWith('/api/')) {
    if (isRateLimited(ip)) {
      sendJson(res, 429, { error: '요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요.' });
      return;
    }

    let body = {};
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: '요청 형식이 올바르지 않습니다.' });
      return;
    }

    // 강사 전용 API 분기 (헤더 PIN 인증 + 브루트포스 방어)
    if (pathname.startsWith('/api/admin/')) {
      if (isAdminLocked(ip)) {
        sendJson(res, 429, { error: 'PIN 입력 실패가 너무 많습니다. 1분 후 다시 시도해 주세요.' });
        return;
      }
      const pin = req.headers['x-admin-pin'] || '';
      if (!verifyAdminPin(String(pin))) {
        recordAdminFail(ip);
        sendJson(res, 401, { error: '강사 PIN 번호가 일치하지 않습니다.' });
        return;
      }
      clearAdminFail(ip);

      if (pathname === '/api/admin/verify') {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/admin/set-slide') {
        const idx = Number(body.slideIndex);
        if (Number.isInteger(idx) && idx >= 0 && idx <= 40) {
          state.currentSlide = idx;
          broadcastSnapshot();
        }
        sendJson(res, 200, { ok: true, currentSlide: state.currentSlide });
        return;
      }

      if (pathname === '/api/admin/toggle-accepting') {
        state.acceptingResponses = Boolean(body.accepting);
        broadcastSnapshot();
        sendJson(res, 200, { ok: true, acceptingResponses: state.acceptingResponses });
        return;
      }

      if (pathname === '/api/admin/toggle-question') {
        const id = String(body.id || '');
        const found = state.questions.find(q => q.id === id);
        if (found) {
          found.answered = !found.answered;
          broadcastSnapshot();
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/admin/delete-question') {
        const id = String(body.id || '');
        state.questions = state.questions.filter(q => q.id !== id);
        broadcastSnapshot();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/admin/reset') {
        state = createInitialState();
        broadcastSnapshot();
        sendJson(res, 200, { ok: true, message: '메모리 집계가 모두 초기화되었습니다.' });
        return;
      }

      sendJson(res, 404, { error: 'Unknown admin API' });
      return;
    }

    // 수강생 응답 허용 여부 및 4자리 입장 코드(ROOM_CODE) 검증
    if (!state.acceptingResponses) {
      sendJson(res, 403, { error: '현재 강사가 응답 접수를 잠시 닫아두었습니다.' });
      return;
    }
    const submittedRoom = req.headers['x-room-code'] || body.roomCode || '';
    if (!verifyRoomCode(String(submittedRoom))) {
      sendJson(res, 403, { error: '입장 코드(4자리)가 일치하지 않습니다. 강의 화면의 QR 또는 코드를 확인해 주세요.' });
      return;
    }

    // 익명 기기 토큰을 SHA-256으로 단방향 해시하여 중복 투표 방지에만 사용
    const rawToken = sanitizeText(body.clientToken || '', 80) || `${ip}-${req.headers['user-agent'] || ''}`;
    const clientHash = sha256(rawToken);
    state.uniqueParticipants.add(clientHash);

    // 3-1) OX 퀴즈 투표
    if (pathname === '/api/vote/ox') {
      const qId = String(body.qId || '');
      const choice = String(body.choice || '');
      if (!['q1', 'q2', 'q3', 'q4'].includes(qId) || !['O', 'X'].includes(choice)) {
        sendJson(res, 400, { error: '문항 또는 선택지가 올바르지 않습니다.' });
        return;
      }
      const voters = state.oxVoters[qId];
      const prev = voters.get(clientHash);
      if (prev && prev !== choice) {
        state.ox[qId][prev] = Math.max(0, state.ox[qId][prev] - 1);
      }
      if (prev !== choice) {
        voters.set(clientHash, choice);
        state.ox[qId][choice] += 1;
        broadcastSnapshot();
      }
      sendJson(res, 200, { ok: true, ox: state.ox });
      return;
    }

    // 3-2) 사전 지원 방향 미니 설문
    if (pathname === '/api/vote/track') {
      const choice = String(body.choice || '');
      if (!Object.prototype.hasOwnProperty.call(state.trackPoll, choice)) {
        sendJson(res, 400, { error: '올바른 선택지가 아닙니다.' });
        return;
      }
      const prev = state.trackVoters.get(clientHash);
      if (prev && prev !== choice) {
        state.trackPoll[prev] = Math.max(0, state.trackPoll[prev] - 1);
      }
      if (prev !== choice) {
        state.trackVoters.set(clientHash, choice);
        state.trackPoll[choice] += 1;
        broadcastSnapshot();
      }
      sendJson(res, 200, { ok: true, trackPoll: state.trackPoll });
      return;
    }

    // 3-3) 공고문 급소 7가지 다중 체크
    if (pathname === '/api/vote/checklist') {
      const rawIndices = Array.isArray(body.indices) ? body.indices : [];
      const uniqueIndices = [...new Set(rawIndices.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))];
      const prev = state.checklistVoters.get(clientHash) || [];
      prev.forEach(i => {
        state.checklistCounts[i] = Math.max(0, state.checklistCounts[i] - 1);
      });
      uniqueIndices.forEach(i => {
        state.checklistCounts[i] += 1;
      });
      state.checklistVoters.set(clientHash, uniqueIndices);
      broadcastSnapshot();
      sendJson(res, 200, { ok: true, checklistCounts: state.checklistCounts });
      return;
    }

    // 3-4) 사립 면접 기출 한 줄 답변 키워드 제출
    if (pathname === '/api/interview-note') {
      const text = sanitizeText(body.text || '', 120);
      const questionCat = sanitizeText(body.questionCat || '사립기출', 30);
      if (text.length < 2) {
        sendJson(res, 400, { error: '2자 이상 입력해 주세요.' });
        return;
      }
      state.interviewNotes.unshift({
        id: crypto.randomUUID(),
        questionCat,
        text,
        createdAt: new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
      });
      if (state.interviewNotes.length > 60) state.interviewNotes.length = 60;
      broadcastSnapshot();
      sendJson(res, 200, { ok: true });
      return;
    }

    // 3-5) 상시 익명 질문(Q&A) 제출
    if (pathname === '/api/question') {
      const text = sanitizeText(body.text || '', 240);
      if (text.length < 3) {
        sendJson(res, 400, { error: '질문을 3자 이상 입력해 주세요.' });
        return;
      }
      state.questions.unshift({
        id: crypto.randomUUID(),
        text,
        answered: false,
        createdAt: new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
      });
      if (state.questions.length > 100) state.questions.length = 100;
      broadcastSnapshot();
      sendJson(res, 200, { ok: true });
      return;
    }

    // 3-6) 마무리 만족도 설문 제출
    if (pathname === '/api/survey') {
      if (state.surveyVoters.has(clientHash)) {
        sendJson(res, 409, { error: '이미 설문을 제출하셨습니다. 감사합니다!' });
        return;
      }
      const rating = Number(body.rating);
      const comment = sanitizeText(body.comment || '', 200);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        sendJson(res, 400, { error: '만족도는 1~5점 사이로 선택해 주세요.' });
        return;
      }
      state.surveyVoters.add(clientHash);
      state.surveyRatings[rating] += 1;
      if (comment) {
        state.surveyComments.unshift({
          rating,
          comment,
          createdAt: new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
        });
        if (state.surveyComments.length > 80) state.surveyComments.length = 80;
      }
      broadcastSnapshot();
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  // ── 4) 강사 전용 집계 다운로드 (CSV / JSON · HTTP 헤더 PIN 전용) ─────────
  if (method === 'GET' && (pathname === '/api/admin/export.csv' || pathname === '/api/admin/export.json')) {
    if (isAdminLocked(ip)) {
      sendJson(res, 429, { error: 'PIN 입력 실패가 너무 많습니다. 1분 후 다시 시도해 주세요.' });
      return;
    }
    // 보안 강화: URL 쿼리(?pin=) 대신 HTTP 헤더(x-admin-pin)로만 인증
    const pin = req.headers['x-admin-pin'] || '';
    if (!verifyAdminPin(String(pin))) {
      recordAdminFail(ip);
      sendJson(res, 401, { error: '강사 PIN 번호가 일치하지 않습니다.' });
      return;
    }
    clearAdminFail(ip);
    const reqYear = urlObj.searchParams.get('year') || DEFAULT_YEAR;
    const stamp = new Date().toISOString().slice(0, 10);
    if (pathname.endsWith('.csv')) {
      setSecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="private-exam-poll-${reqYear}-${stamp}.csv"`
      });
      res.end(buildCsvReport(reqYear));
      return;
    }
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="private-exam-poll-${reqYear}-${stamp}.json"`
    });
    res.end(JSON.stringify({ ...getPublicSnapshot(), year: reqYear }, null, 2));
    return;
  }

  // ── 5) 서버 기본 정보 & 사용 가능 연도 목록 (HTTPS 배포/프록시 자동 감지) ─
  if (method === 'GET' && pathname === '/api/years') {
    const years = getAvailableYears();
    sendJson(res, 200, {
      latestYear: getLatestYear(),
      years
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/info') {
    const lanIp = getLocalLanIp();
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const forwardedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const isLocalHost = !forwardedHost || /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(forwardedHost);

    // 배포(Render·Railway·Cloudflare Tunnel 등) 시 HTTPS 공개 주소를 QR 링크로 자동 사용
    const publicJoinUrl = (!isLocalHost && forwardedProto)
      ? `${forwardedProto}://${forwardedHost}/join`
      : (!isLocalHost ? `http://${forwardedHost}/join` : `http://${lanIp}:${PORT}/join`);

    sendJson(res, 200, {
      defaultYear: getLatestYear(),
      years: getAvailableYears(),
      roomCode: ROOM_CODE,
      port: PORT,
      lanJoinUrl: publicJoinUrl
    });
    return;
  }

  sendJson(res, 404, { error: '페이지를 찾을 수 없습니다.' });
});

server.listen(PORT, '0.0.0.0', () => {
  const lanIp = getLocalLanIp();
  console.log('==============================================================');
  console.log('  부산 사립 중등 임용 특강 서버 시작 (DB 미사용 · 메모리 집계)');
  console.log('--------------------------------------------------------------');
  console.log(`  강사 슬라이드 화면 : http://localhost:${PORT}`);
  console.log(`  학생 스마트폰 참여 : http://${lanIp}:${PORT}/join`);
  console.log(`  입장 코드 (안내용) : ${ROOM_CODE}`);
  console.log(`  강사 관리 PIN      : ${RAW_ADMIN_PIN}  (초기화/다운로드 시 필요)`);
  console.log('--------------------------------------------------------------');
  console.log('  ※ 서버를 종료하면 모든 응답 데이터가 메모리에서 삭제됩니다.');
  console.log('==============================================================');
});
