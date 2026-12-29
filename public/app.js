/**
 * =============================================================================
 * 부산 사립 중등 임용 특강 V3.0 — 프레젠테이션 & 실시간 참여 연동 스크립트
 * -----------------------------------------------------------------------------
 * 1) data/YYYY.json 파일을 읽어 연도별 최신 데이터를 자동으로 화면에 반영합니다.
 * 2) SSE(/api/stream)로 DB 없는 서버 메모리 집계 결과를 실시간 표시합니다.
 * 3) XSS 방지를 위해 사용자 입력 텍스트는 모두 textContent로 안전하게 출력합니다.
 * =============================================================================
 */
(function () {
  const stage = document.getElementById('stage');
  const slides = Array.from(document.querySelectorAll('.slide'));
  const slideSelect = document.getElementById('slideSelect');
  const secBtns = Array.from(document.querySelectorAll('[data-sec-jump]'));
  const notesDrawer = document.getElementById('notesDrawer');
  const notesTitle = document.getElementById('notesTitle');
  const notesBody = document.getElementById('notesBody');
  const toast = document.getElementById('toast');
  const tooltip = document.getElementById('chartTooltip');

  const params = new URLSearchParams(location.search);
  const urlYear = /^[0-9]{4}$/.test(params.get('year') || '') ? params.get('year') : '';
  let ACTIVE_YEAR = urlYear || '2027';

  let currentIdx = 0;
  let lectureData = null;
  let latestSnapshot = null;
  let adminPin = '';
  let joinUrl = `${location.origin}/join?year=${ACTIVE_YEAR}`;

  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 2300);
  }

  function showTip(e, html) {
    tooltip.innerHTML = html;
    tooltip.classList.add('show');
    const tw = tooltip.offsetWidth || 200;
    const left = e.clientX + 14 + tw > window.innerWidth ? e.clientX - tw - 14 : e.clientX + 14;
    tooltip.style.left = Math.max(10, left) + 'px';
    tooltip.style.top = Math.max(10, e.clientY - 14) + 'px';
  }
  function hideTip() { tooltip.classList.remove('show'); }

  // ── 1. 슬라이드 드롭다운 & 1280×720 스케일링 ──────────────────────────────
  slides.forEach((s, i) => {
    const opt = document.createElement('option');
    opt.value = i;
    opt.textContent = `${String(i + 1).padStart(2, '0')} / ${slides.length} · ${s.dataset.title || ''}`;
    slideSelect.appendChild(opt);
  });

  function scaleStage() {
    const vw = window.innerWidth - 28;
    const vh = window.innerHeight - 74;
    const scale = Math.min(vw / 1280, vh / 720, 1.35);
    stage.style.transform = `scale(${Math.max(0.32, scale)})`;
  }
  window.addEventListener('resize', scaleStage);
  scaleStage();

  function showSlide(idx) {
    currentIdx = Math.max(0, Math.min(slides.length - 1, idx));
    slides.forEach((s, i) => s.classList.toggle('active', i === currentIdx));
    slideSelect.value = currentIdx;
    const activeSlide = slides[currentIdx];
    const sec = activeSlide.dataset.sec;
    secBtns.forEach(b => b.classList.toggle('active-sec', b.dataset.secJump === sec));
    notesTitle.textContent = `Slide ${String(currentIdx + 1).padStart(2, '0')} · ${activeSlide.dataset.title || ''}`;
    notesBody.textContent = activeSlide.dataset.note || '';
  }

  document.getElementById('prevBtn').addEventListener('click', () => showSlide(currentIdx - 1));
  document.getElementById('nextBtn').addEventListener('click', () => showSlide(currentIdx + 1));
  slideSelect.addEventListener('change', e => showSlide(Number(e.target.value)));
  secBtns.forEach(btn => btn.addEventListener('click', () => showSlide(Number(btn.dataset.target))));
  document.querySelectorAll('[data-jump]').forEach(el => el.addEventListener('click', () => showSlide(Number(el.dataset.jump))));
  document.getElementById('notesBtn').addEventListener('click', () => notesDrawer.classList.toggle('open'));
  document.getElementById('closeNotesBtn').addEventListener('click', () => notesDrawer.classList.remove('open'));
  document.getElementById('printBtn').addEventListener('click', () => window.print());
  document.getElementById('fullBtn').addEventListener('click', () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
    else document.exitFullscreen?.();
  });

  document.addEventListener('keydown', e => {
    const tag = document.activeElement?.tagName;
    if (tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') showSlide(currentIdx + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') showSlide(currentIdx - 1);
    else if (e.key === ' ' && tag !== 'BUTTON' && tag !== 'A') { e.preventDefault(); showSlide(currentIdx + 1); }
    else if (e.key.toLowerCase() === 'n') notesDrawer.classList.toggle('open');
    else if (e.key.toLowerCase() === 'f') document.getElementById('fullBtn').click();
  });

  // ── 2. 모달 열기/닫기 ─────────────────────────────────────────────────────
  function openModal(id) { document.getElementById(id).classList.add('open'); }
  function closeModal(id) { document.getElementById(id).classList.remove('open'); }
  document.querySelectorAll('[data-close-modal]').forEach(btn => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll('.modal-backdrop').forEach(bd => {
    bd.addEventListener('click', e => { if (e.target === bd) bd.classList.remove('open'); });
  });

  document.getElementById('qrBtn').addEventListener('click', () => openModal('qrModal'));
  document.getElementById('qaBtn').addEventListener('click', () => openModal('qaModal'));
  document.getElementById('exportBtn').addEventListener('click', () => openModal('exportModal'));
  document.getElementById('openExportFromLast').addEventListener('click', () => openModal('exportModal'));

  document.getElementById('copyJoinUrlBtn').addEventListener('click', () => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(joinUrl).then(() => showToast('참여 링크가 복사되었습니다!'));
    } else {
      showToast(joinUrl);
    }
  });

  // ── 3. 데이터 바인딩 (data/YYYY.json · 최신 연도 자동 감지) ───────────────
  async function loadYearData() {
    try {
      if (!urlYear) {
        const yRes = await fetch('/api/years');
        if (yRes.ok) {
          const yInfo = await yRes.json();
          if (yInfo.latestYear) ACTIVE_YEAR = yInfo.latestYear;
        }
      }
      const res = await fetch(`/data/${ACTIVE_YEAR}.json`);
      if (!res.ok) throw new Error('데이터 파일 없음');
      lectureData = await res.json();
      renderFromData(lectureData);
    } catch {
      showToast(`data/${ACTIVE_YEAR}.json 로드 실패`);
    }
  }

  function renderFromData(data) {
    document.title = `${data.meta.titleLine1} ${data.meta.titleLine2} — 특강 (${data.meta.version})`;
    document.getElementById('coverBadgeYear').textContent = `특강 · ${data.meta.academicYearLabel}`;
    document.getElementById('coverTitle1').textContent = data.meta.titleLine1;
    document.getElementById('coverTitle2').textContent = data.meta.titleLine2;
    document.getElementById('coverSources').textContent = data.meta.sourceSummary;

    // Cover Stats
    const coverStats = document.getElementById('coverStats');
    coverStats.innerHTML = '';
    data.coverStats.forEach(s => {
      const card = document.createElement('div');
      card.className = 'cover-stat-card';
      const lbl = document.createElement('div');
      lbl.className = 'cover-stat-label';
      lbl.textContent = s.label;
      const val = document.createElement('div');
      val.className = `cover-stat-val ${s.color || ''}`;
      val.textContent = s.value;
      const sub = document.createElement('div');
      sub.className = 'cover-stat-sub';
      sub.textContent = s.sub;
      card.append(lbl, val, sub);
      coverStats.appendChild(card);
    });

    // Slide 02: OX Quiz Cards (실시간 투표 바 포함)
    const quizGrid = document.getElementById('quizGrid');
    quizGrid.innerHTML = '';
    data.oxQuiz.forEach(q => {
      const card = document.createElement('div');
      card.className = 'quiz-card';
      card.tabIndex = 0;
      card.dataset.qid = q.id;
      card.innerHTML = `
        <div>
          <div class="quiz-q-head">
            <span class="quiz-num">${q.badge}</span>
            <span class="quiz-status">클릭하여 정답 확인</span>
            <span class="quiz-ox-badge">정답 : ${q.answer}</span>
          </div>
          <div class="quiz-question">${q.question}</div>
        </div>
        <div class="quiz-live-bar">
          <div class="live-bar-labels">
            <span id="oxLblO_${q.id}">O · 0명 (0%)</span>
            <span id="oxLblX_${q.id}">X · 0명 (0%)</span>
          </div>
          <div class="live-bar-track">
            <div class="live-bar-o" id="oxBarO_${q.id}" style="width:0%;"></div>
            <div class="live-bar-x" id="oxBarX_${q.id}" style="width:0%;"></div>
          </div>
        </div>
        <div class="quiz-prompt"><span>의견 확인 후 클릭</span><span>정답 보기 →</span></div>
        <div class="quiz-answer"><strong>${q.explanationLead}</strong> ${q.explanationBody}</div>
      `;
      card.addEventListener('click', () => card.classList.toggle('revealed'));
      card.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); card.classList.toggle('revealed'); }
      });
      quizGrid.appendChild(card);
    });

    // 연도 자동 바인딩 (내년 2028.json 교체 시 일괄 반영)
    const yr = String(data.meta.schoolYear);
    const nextYr = String(Number(data.meta.schoolYear) + 1);
    document.querySelectorAll('.js-year').forEach(el => { el.textContent = yr; });
    document.querySelectorAll('.js-next-year').forEach(el => { el.textContent = nextYr; });

    // 링크 자동 바인딩
    if (data.links) {
      const setHref = (id, url) => { const el = document.getElementById(id); if (el && url) el.href = url; };
      setHref('bmEdurecruit', data.links.edurecruit);
      setHref('bmBusanEdu', data.links.busanEdu);
      setHref('bmSchoolInfo', data.links.schoolInfo);
      setHref('bmShimpyo', data.links.maumShimpyo);
      setHref('shimpyoLinkBtn', data.links.maumShimpyo);
      const urlBox = document.getElementById('shimpyoUrlBox');
      if (urlBox && data.links.maumShimpyo) urlBox.textContent = data.links.maumShimpyo;
    }

    // 위탁 2트랙 바 자동 바인딩 (Slide 07)
    if (data.tracks) {
      const bindBar = (prefix, obj) => {
        if (!obj) return;
        const l = document.getElementById(`${prefix}Left`);
        const r = document.getElementById(`${prefix}Right`);
        const ll = document.getElementById(`${prefix}LeftLbl`);
        const rl = document.getElementById(`${prefix}RightLbl`);
        if (l) { l.style.width = `${obj.leftPct}%`; l.textContent = obj.leftText; }
        if (r) { r.style.width = `${obj.rightPct}%`; r.textContent = obj.rightText; }
        if (ll) ll.textContent = obj.leftLabel;
        if (rl) rl.textContent = obj.rightLabel;
      };
      bindBar('trEnt', data.tracks.entrustmentSplit);
      bindBar('trSim', data.tracks.simultaneousSplit);
      bindBar('trMul', data.tracks.multipleSplit);
    }

    // Slide 04: Busan Market KPI + SVG + Top 5
    const bm = data.busanMarket;
    document.getElementById('kpiMidShare').textContent = bm.kpis.middleSchoolShare;
    document.getElementById('kpiHighShare').textContent = bm.kpis.highSchoolShare;
    document.getElementById('kpiHighSub').textContent = `중등 ${bm.kpis.middleSchoolShare} · 고교 ${bm.kpis.highSchoolRatio}`;
    document.getElementById('kpiPrvShare').textContent = bm.kpis.privateShare;
    document.getElementById('kpiPrvSub').textContent = bm.kpis.privateRatio;
    document.getElementById('kpiPubComp').textContent = bm.kpis.publicComp;
    document.getElementById('kpiPrvComp').textContent = bm.kpis.privateComp;
    document.getElementById('kpiCompSub').textContent = bm.kpis.compSub;
    document.getElementById('pnuMatchPct').textContent = bm.pnuMatchPct;
    if (bm.pnuMatchText) document.getElementById('pnuMatchDesc').textContent = bm.pnuMatchText;
    document.getElementById('pnuFootnote').textContent = bm.pnuFootnote;

    const top5Bars = document.getElementById('top5Bars');
    top5Bars.innerHTML = '';
    bm.top5Subjects.forEach(s => {
      const row = document.createElement('div');
      row.className = 'subj-item';
      row.innerHTML = `<span class="subj-lbl">${s.name}</span><div class="subj-track"><div class="subj-fill" style="width:${s.pct}%;"></div></div><span class="subj-val">${s.count}명 <span>(${s.corps}법인)</span></span>`;
      top5Bars.appendChild(row);
    });

    renderTrendChart(bm.trend3Years, bm.trendBadges);

    // Slide 05: 4개 지역 공·사립 통합 비교
    renderRegionComparison(data.regionComparison, data.regionComparisonNote);

    // Slide 06: Law
    if (data.lawUpdate) {
      document.getElementById('lawBadge').textContent = data.lawUpdate.badge;
      document.getElementById('lawArticle').textContent = data.lawUpdate.article;
      document.getElementById('lawCourtCase').textContent = data.lawUpdate.courtCase;
    }

    // Slide 09: Timeline
    const tlStrip = document.getElementById('timelineStrip');
    tlStrip.innerHTML = '';
    data.timeline.forEach(t => {
      const node = document.createElement('div');
      node.className = `tl-node ${t.state || ''}`;
      node.innerHTML = `<div class="tl-date">${t.date}</div><div class="tl-title">${t.title}</div><div class="tl-sub">${t.sub}</div>`;
      tlStrip.appendChild(node);
    });

    // Slide 14: Policy
    const pol = data.educationOfficePolicy;
    document.getElementById('policyYearLabel').textContent = `${pol.year} 부산광역시교육청 비전 & 교육지표`;
    document.getElementById('policyVision').textContent = pol.vision;
    document.getElementById('policyIndicator').textContent = `| 지표: ${pol.indicator}`;
    const policyTasks = document.getElementById('policyTasks');
    policyTasks.innerHTML = '';
    pol.tasks.forEach(task => {
      const c = document.createElement('div');
      c.className = 'policy-card';
      c.innerHTML = `<div class="policy-num">${pol.year} 역점과제 ${task.num}</div><div class="policy-h">${task.title}</div><div class="policy-sub">${task.sub}</div>`;
      policyTasks.appendChild(c);
    });

    if (latestSnapshot) applyLiveSnapshot(latestSnapshot);
  }

  document.getElementById('revealAllBtn').addEventListener('click', () => {
    document.querySelectorAll('.quiz-card').forEach(c => c.classList.add('revealed'));
  });
  document.getElementById('resetQuizBtn').addEventListener('click', () => {
    document.querySelectorAll('.quiz-card').forEach(c => c.classList.remove('revealed'));
  });

  // ── 4. SVG 차트 렌더링 ────────────────────────────────────────────────────
  function renderTrendChart(data, badges) {
    const svg = document.getElementById('trendSvg');
    svg.innerHTML = '';
    const NS = 'http://www.w3.org/2000/svg';
    const mk = (t, a, txt) => {
      const n = document.createElementNS(NS, t);
      for (const k in a) n.setAttribute(k, a[k]);
      if (txt !== undefined) n.textContent = txt;
      return n;
    };
    const padL = 44, padR = 16, padT = 34, padB = 44;
    const chartW = 620 - padL - padR, chartH = 278 - padT - padB, yMax = 650;
    const yPos = v => padT + chartH - (v / yMax) * chartH;

    [0, 150, 300, 450, 600].forEach(v => {
      const y = yPos(v);
      svg.appendChild(mk('line', { x1: padL, y1: y, x2: 620 - padR, y2: y, stroke: v === 0 ? '#CBD5E1' : '#EEF2F6', 'stroke-width': 1 }));
      svg.appendChild(mk('text', { x: padL - 8, y: y + 4, 'text-anchor': 'end', fill: '#64748B', 'font-size': 11.5 }, v));
    });

    const groupW = chartW / data.length, barW = 54, gap = 12;
    data.forEach((d, i) => {
      const cx = padL + groupW * (i + 0.5);
      const xPub = cx - gap / 2 - barW, xPrv = cx + gap / 2;
      const yPub = yPos(d.pub), hPub = yPos(0) - yPub;
      const yPrv = yPos(d.prv), hPrv = yPos(0) - yPrv;

      const gPub = mk('g', { class: 'svg-bar-interactive' });
      gPub.appendChild(mk('rect', { x: xPub, y: yPub, width: barW, height: hPub, rx: 6, fill: '#94A3B8' }));
      gPub.appendChild(mk('text', { x: xPub + barW / 2, y: yPub - 7, 'text-anchor': 'middle', fill: '#334155', 'font-size': 13, 'font-weight': 800 }, d.pub + '명'));
      gPub.addEventListener('mousemove', e => showTip(e, `<strong>${d.year} 공립</strong><br/>선발: ${d.pub}명 (전체 ${d.total}명)<br/>${d.pubNote}`));
      gPub.addEventListener('mouseleave', hideTip);
      svg.appendChild(gPub);

      const gPrv = mk('g', { class: 'svg-bar-interactive' });
      gPrv.appendChild(mk('rect', { x: xPrv, y: yPrv, width: barW, height: hPrv, rx: 6, fill: '#1A73E8' }));
      gPrv.appendChild(mk('text', { x: xPrv + barW / 2, y: yPrv - 22, 'text-anchor': 'middle', fill: '#1557B0', 'font-size': 11.5, 'font-weight': 700 }, `(${d.share})`));
      gPrv.appendChild(mk('text', { x: xPrv + barW / 2, y: yPrv - 7, 'text-anchor': 'middle', fill: '#1A73E8', 'font-size': 13, 'font-weight': 800 }, d.prv + '명'));
      gPrv.addEventListener('mousemove', e => showTip(e, `<strong>${d.year} 사립(위탁)</strong><br/>선발: ${d.prv}명 (비중 ${d.share})<br/>${d.prvNote}`));
      gPrv.addEventListener('mouseleave', hideTip);
      svg.appendChild(gPrv);

      if (i === data.length - 1 && badges) {
        svg.appendChild(mk('rect', { x: xPub - 14, y: yPub - 44, width: 82, height: 22, rx: 11, fill: '#FFF2E6', stroke: '#FA903E', 'stroke-width': 1.2 }));
        svg.appendChild(mk('text', { x: xPub + 27, y: yPub - 29, 'text-anchor': 'middle', fill: '#C2410C', 'font-size': 11, 'font-weight': 800 }, badges.pub || ''));
        svg.appendChild(mk('rect', { x: xPrv - 12, y: yPrv - 62, width: 78, height: 22, rx: 11, fill: '#E6F8F1', stroke: '#10B981', 'stroke-width': 1.2 }));
        svg.appendChild(mk('text', { x: xPrv + 27, y: yPrv - 47, 'text-anchor': 'middle', fill: '#047857', 'font-size': 11, 'font-weight': 800 }, badges.prv || ''));
      }

      svg.appendChild(mk('text', { x: cx, y: yPos(0) + 20, 'text-anchor': 'middle', fill: '#0F172A', 'font-size': 13, 'font-weight': i === 2 ? 800 : 600 }, d.year));
      svg.appendChild(mk('text', { x: cx, y: yPos(0) + 36, 'text-anchor': 'middle', fill: '#64748B', 'font-size': 11.5 }, `총 ${d.total}명${i === 2 ? '*' : ''}`));
    });
  }

  function renderRegionComparison(regions, note) {
    document.getElementById('regionCompNote').textContent = note;

    // 비교 표
    const tbody = document.getElementById('regionCompBody');
    tbody.innerHTML = '';
    regions.forEach(r => {
      const tr = document.createElement('tr');
      if (r.isMain) tr.className = 'row-main';
      tr.innerHTML = `
        <td><strong>${r.region}</strong><br/><span style="font-size:11px;color:#64748B;">${r.corps}</span></td>
        <td><strong>${r.publicSelectedLabel}</strong> · ${r.publicApplicants}<br/><span style="color:#0F2544;font-weight:700;">경쟁률 ${r.publicComp}</span><br/><span style="font-size:11px;color:#64748B;">${r.publicNote}</span></td>
        <td><strong>${r.selectedLabel}</strong> · ${r.privateApplicants}<br/><span style="color:#1557B0;font-weight:700;">경쟁률 ${r.privateComp}</span></td>
        <td><strong>${r.sharePct}%</strong><br/><span style="font-size:11px;color:#64748B;">${r.multiple}</span></td>
        <td><div style="font-weight:700;color:#0F172A;margin-bottom:2px;">${r.applicationRule}</div><div style="font-size:11.8px;color:#1E3A8A;">${r.highlight}</div></td>
      `;
      tbody.appendChild(tr);
    });

    // 공립 vs 사립 선발 인원 비교 막대 SVG
    const svg = document.getElementById('regionCompSvg');
    svg.innerHTML = '';
    const NS = 'http://www.w3.org/2000/svg';
    const mk = (t, a, txt) => {
      const n = document.createElementNS(NS, t);
      for (const k in a) n.setAttribute(k, a[k]);
      if (txt !== undefined) n.textContent = txt;
      return n;
    };
    const padL = 42, padR = 14, padT = 24, padB = 30;
    const chartW = 600 - padL - padR, chartH = 175 - padT - padB, yMax = 750;
    const yPos = v => padT + chartH - (v / yMax) * chartH;

    [0, 250, 500, 750].forEach(v => {
      const y = yPos(v);
      svg.appendChild(mk('line', { x1: padL, y1: y, x2: 600 - padR, y2: y, stroke: v === 0 ? '#CBD5E1' : '#EEF2F6', 'stroke-width': 1 }));
      svg.appendChild(mk('text', { x: padL - 6, y: y + 4, 'text-anchor': 'end', fill: '#64748B', 'font-size': 10.5 }, v));
    });

    const groupW = chartW / regions.length, barW = 36, gap = 8;
    regions.forEach((r, i) => {
      const cx = padL + groupW * (i + 0.5);
      const xPub = cx - gap / 2 - barW, xPrv = cx + gap / 2;
      const yPub = yPos(r.publicSelected), hPub = yPos(0) - yPub;
      const yPrv = yPos(r.selected), hPrv = yPos(0) - yPrv;

      const labelName = r.region.replace(' (메인)', '').replace(' (비교)', '');
      const g1 = mk('g', { class: 'svg-bar-interactive' });
      g1.appendChild(mk('rect', { x: xPub, y: yPub, width: barW, height: hPub, rx: 5, fill: '#64748B' }));
      g1.appendChild(mk('text', { x: xPub + barW / 2, y: yPub - 5, 'text-anchor': 'middle', fill: '#334155', 'font-size': 11, 'font-weight': 800 }, r.publicSelected));
      g1.addEventListener('mousemove', e => showTip(e, `<strong>${r.region} 공립</strong><br/>선발: ${r.publicSelectedLabel}<br/>지원: ${r.publicApplicants}<br/>경쟁률: ${r.publicComp}`));
      g1.addEventListener('mouseleave', hideTip);
      svg.appendChild(g1);

      const g2 = mk('g', { class: 'svg-bar-interactive' });
      g2.appendChild(mk('rect', { x: xPrv, y: yPrv, width: barW, height: hPrv, rx: 5, fill: r.isMain ? '#1A73E8' : '#38BDF8' }));
      g2.appendChild(mk('text', { x: xPrv + barW / 2, y: yPrv - 5, 'text-anchor': 'middle', fill: '#1557B0', 'font-size': 11, 'font-weight': 800 }, r.selected));
      g2.addEventListener('mousemove', e => showTip(e, `<strong>${r.region} 사립(위탁)</strong><br/>선발: ${r.selectedLabel} (${r.corps})<br/>경쟁률: ${r.privateComp}<br/>사립 비중: ${r.sharePct}%`));
      g2.addEventListener('mouseleave', hideTip);
      svg.appendChild(g2);

      svg.appendChild(mk('text', { x: cx, y: yPos(0) + 18, 'text-anchor': 'middle', fill: r.isMain ? '#1557B0' : '#0F172A', 'font-size': 12.5, 'font-weight': r.isMain ? 900 : 700 }, labelName));
    });
  }

  // ── 5. 기존 인터랙션 (시뮬레이터, 공고 탭, 타이머, 기출 덱, 아코디언, 플랜) ──
  let simRegion = 'busan', simScenario = 'full';
  const regionBtns = Array.from(document.querySelectorAll('[data-region]'));
  const scenarioBtns = Array.from(document.querySelectorAll('[data-scenario]'));

  function renderSimulator() {
    const privFull = [
      { name: '단독 지원자 A', type: 'priv', score: 74 },
      { name: '단독 지원자 B', type: 'priv', score: 71 },
      { name: '단독 지원자 C', type: 'priv', score: 68 },
      { name: '단독 지원자 D', type: 'priv', score: 66 },
      { name: '단독 지원자 E', type: 'priv', score: 63 },
      { name: '단독 지원자 F', type: 'priv', score: 61 }
    ];
    const simul = [
      { name: '동시 2지망 X (공립 탈락)', type: 'simul', score: 82 },
      { name: '동시 2지망 Y (공립 탈락)', type: 'simul', score: 80 },
      { name: '동시 2지망 Z (공립 탈락)', type: 'simul', score: 77 }
    ];
    const priv = simScenario === 'full' ? privFull : privFull.slice(0, 4);
    const allPool = [...simul, ...priv];
    const quota = 6;
    const winners = simRegion === 'busan'
      ? [...priv.slice(0, quota), ...simul.slice(0, quota - Math.min(priv.length, quota))]
      : [...allPool].sort((a, b) => b.score - a.score).slice(0, quota);

    document.getElementById('poolList').innerHTML = allPool.map(c => `
      <div class="cand-row ${c.type}">
        <div class="cand-left"><span class="cand-badge ${c.type}">${c.type === 'priv' ? '사립 단독(1지망)' : '동시지원(2지망)'}</span><span>${c.name}</span></div>
        <span class="cand-score">${c.score}점</span>
      </div>`).join('');

    document.getElementById('slotList').innerHTML = winners.map((w, idx) => `
      <div class="cand-row pass ${w.type}">
        <div class="cand-left"><strong style="color:var(--navy); width:20px;">#${idx + 1}</strong><span class="cand-badge ${w.type}">${w.type === 'priv' ? '단독' : '동시 2지망'}</span><span>${w.name} (${w.score}점)</span></div>
        <span class="cand-tag-in">${simRegion === 'busan' ? (w.type === 'priv' ? '① 단독 우선 합격' : '② 미달분 충원') : '통합 성적순 합격'}</span>
      </div>`).join('');

    const badge = document.getElementById('ruleBadge');
    const verdict = document.getElementById('verdictBox');
    if (simRegion === 'busan' && simScenario === 'full') {
      badge.textContent = '부산·경기 규정 적용'; verdict.className = 'verdict-box';
      verdict.innerHTML = '<strong>[부산·경기 시나리오 A]</strong> 사립 단독 합격자 6명으로 마감됩니다. 2지망 동시지원자(82·80·77점)는 점수가 높아도 <strong>전원 자동 탈락</strong>합니다.';
    } else if (simRegion === 'busan') {
      badge.textContent = '부산·경기 규정 적용'; verdict.className = 'verdict-box';
      verdict.innerHTML = '<strong>[부산·경기 시나리오 B]</strong> 사립 단독 4명이 먼저 합격하고, 미달한 <strong>2자리만</strong> 2지망 고득점자(82·80점)로 충원됩니다.';
    } else {
      badge.textContent = '서울 규정 비교 적용'; verdict.className = 'verdict-box seoul';
      verdict.innerHTML = '<strong>[서울 방식 비교]</strong> 단독 우선 없이 전체를 합산해 <strong>성적 상위 6명</strong>을 선발합니다. 같은 점수라도 부산과 결과가 완전히 다릅니다.';
    }
  }
  regionBtns.forEach(b => b.addEventListener('click', () => { simRegion = b.dataset.region; regionBtns.forEach(x => x.classList.toggle('active', x === b)); renderSimulator(); }));
  scenarioBtns.forEach(b => b.addEventListener('click', () => { simScenario = b.dataset.scenario; scenarioBtns.forEach(x => x.classList.toggle('active', x === b)); renderSimulator(); }));
  renderSimulator();

  // 공고 탭
  const annBtns = Array.from(document.querySelectorAll('[data-ann]'));
  const annPanels = Array.from(document.querySelectorAll('[data-ann-panel]'));
  annBtns.forEach(b => b.addEventListener('click', () => {
    annBtns.forEach(x => x.classList.toggle('active', x === b));
    annPanels.forEach(p => p.classList.toggle('active', p.dataset.annPanel === b.dataset.ann));
  }));

  // 체크리스트 & 타이머
  const chkItems = Array.from(document.querySelectorAll('.chk-item'));
  chkItems.forEach(item => item.addEventListener('click', () => item.classList.toggle('checked')));
  document.getElementById('checkAllBtn').addEventListener('click', () => {
    const allChecked = chkItems.every(i => i.classList.contains('checked'));
    chkItems.forEach(i => i.classList.toggle('checked', !allChecked));
  });

  function createTimer(displayId, defaultSec) {
    let sec = defaultSec, iv = null;
    const el = document.getElementById(displayId);
    function render() {
      el.textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
      el.classList.toggle('done', sec === 0);
    }
    return {
      start() { if (iv) return; if (sec === 0) sec = defaultSec; iv = setInterval(() => { if (sec > 0) { sec--; render(); } else { clearInterval(iv); iv = null; } }, 1000); },
      pause() { clearInterval(iv); iv = null; },
      reset(n) { clearInterval(iv); iv = null; sec = n ?? defaultSec; render(); }
    };
  }
  const wkTimer = createTimer('wkTimer', 120);
  document.getElementById('wkStartBtn').addEventListener('click', () => wkTimer.start());
  document.getElementById('wkPauseBtn').addEventListener('click', () => wkTimer.pause());
  document.getElementById('wkResetBtn').addEventListener('click', () => wkTimer.reset(120));

  const brkTimer = createTimer('brkTimer', 300);
  document.getElementById('brkStartBtn').addEventListener('click', () => brkTimer.start());
  document.getElementById('brkPauseBtn').addEventListener('click', () => brkTimer.pause());
  document.getElementById('brkResetBtn').addEventListener('click', () => brkTimer.reset(300));
  document.querySelectorAll('[data-brk-preset]').forEach(btn => btn.addEventListener('click', () => brkTimer.reset(Number(btn.dataset.brkPreset))));
  document.getElementById('copyShimpyoBtn').addEventListener('click', () => {
    const url = 'https://maum-shimpyo.kimjj0709.workers.dev/';
    navigator.clipboard?.writeText(url).then(() => showToast('마음쉼표 링크가 복사되었습니다!'));
  });

  // 특이점 표 강조 + 기출 덱
  const diffRows = Array.from(document.querySelectorAll('#diffTable tbody tr'));
  diffRows.forEach(tr => tr.addEventListener('click', () => { diffRows.forEach(r => r.classList.remove('spot')); tr.classList.add('spot'); }));

  const privateBank = [
    { cat: '[지원동기·건학이념]', q: '“사립학교를 지원한 이유가 무엇이며, 우리 학교에서 일하게 될 경우 최종 목표는 무엇인가요?”', tip: '공립 기본(교육철학) + 사립 대응: 순환전보 없는 환경에서 건학이념과 연계한 교과·동아리·진학 프로젝트를 10년 이상 장기 축적하겠다고 답하세요.' },
    { cat: '[학교 리서치]', q: '“학교 홈페이지에 들어가 보셨나요? 인상 깊었던 점과 고쳤으면 하는 점을 말해 주세요.”', tip: '누리집 특색사업 강점 2가지를 칭찬한 뒤, 학생·학부모 접근성을 높이는 개선 아이디어 1가지를 건설적으로 제안하세요.' },
    { cat: '[교직관·소명]', q: '“교직은 노동직, 성직, 전문직 중 무엇이라고 생각하며 그 이유는 무엇인가요?”', tip: '전문직을 중심축으로 두되 성직의 사명감을 겸비해 장기 근속하며 학교를 지키겠다고 연결하세요.' },
    { cat: '[조직·행정 딜레마]', q: '“업무분장표에 없는 일을 선배 교사가 ‘원래 신규가 하는 일’이라며 지시한다면?”', tip: '즉각 거부·맹목 수용 모두 피하고, 정중히 취지를 경청한 뒤 필요 시 부장교사·업무분장 협의로 조율하세요.' },
    { cat: '[선배·상사 소통]', q: '“공문을 직접 고쳐주는 부장과 다시 고쳐 오라는 부장 중 누가 낫습니까?”', tip: '수정을 요청해 주시는 부장님을 선택해 근거를 배우며 행정 전문성을 키우겠다는 성장 태도를 보여주세요.' },
    { cat: '[수업·평가 전문성]', q: '“무기력한 학생에게 적합한 평가 방법 2가지와 세특 작성 요령을 말해 주세요.”', tip: '포트폴리오·자기성찰평가를 제시하고, 세특은 관찰 기록 기반 ‘학습 과정 → 변화 → 교과 역량’으로 기술하세요.' },
    { cat: '[생활지도·학폭]', q: '“담임 반 파벌 학폭으로 피해자 보호자가 신고한 경우 교사의 역할은?”', tip: '즉시 분리·법정 절차를 엄수하면서 회복적 서클·또래조정으로 관계 회복과 2차 피해 방지를 지원하세요.' },
    { cat: '[학급경영·학부모]', q: '“담임 급훈과 학부모 상담 시 가장 필요한 능력은?”', tip: '자율·존중 기반 급훈과 함께 객관적 관찰 기록으로 학부모와 교육적 신뢰를 구축하세요.' }
  ];
  let randIdx = 0;
  const randCatEl = document.getElementById('randCat');
  const randCountEl = document.getElementById('randCount');
  const randQEl = document.getElementById('randQuestion');
  const randTipBox = document.getElementById('randTipBox');
  const randTipBtn = document.getElementById('randTipBtn');
  function setTipVisible(open) {
    const item = privateBank[randIdx];
    randTipBox.classList.toggle('open', open);
    randTipBox.textContent = '';
    const strong = document.createElement('strong');
    strong.textContent = open ? '💡 답변 핵심: ' : '🔒 답변 핵심 가려짐 — ';
    randTipBox.append(strong, open ? item.tip : '클릭하거나 위 버튼을 누르면 공립 기본 + 사립 대응 포인트가 나타납니다.');
    randTipBtn.textContent = open ? '🙈 핵심 숨기기' : '💡 핵심 보기';
  }
  document.getElementById('randNextBtn').addEventListener('click', () => {
    randIdx = (randIdx + 1) % privateBank.length;
    randCountEl.textContent = `${randIdx + 1} / ${privateBank.length}`;
    randCatEl.textContent = privateBank[randIdx].cat;
    randQEl.textContent = 'Q. ' + privateBank[randIdx].q;
    setTipVisible(false);
  });
  randTipBtn.addEventListener('click', () => setTipVisible(!randTipBox.classList.contains('open')));
  randTipBox.addEventListener('click', () => setTipVisible(!randTipBox.classList.contains('open')));

  // 아코디언 & 플랜 탭
  const accItems = Array.from(document.querySelectorAll('#accList .acc-item'));
  function syncChevrons() { accItems.forEach(it => { const ch = it.querySelector('.acc-chev'); if (ch) ch.textContent = it.classList.contains('open') ? '접기 ▲' : '펼치기 ▼'; }); }
  accItems.forEach(item => item.querySelector('.acc-head').addEventListener('click', () => {
    const wasOpen = item.classList.contains('open');
    accItems.forEach(i => i.classList.remove('open'));
    if (!wasOpen) item.classList.add('open');
    syncChevrons();
  }));
  document.getElementById('accToggleAllBtn').addEventListener('click', () => {
    const allOpen = accItems.every(i => i.classList.contains('open'));
    accItems.forEach(i => i.classList.toggle('open', !allOpen));
    syncChevrons();
  });

  const planBtns = Array.from(document.querySelectorAll('[data-plan]'));
  const planPanels = Array.from(document.querySelectorAll('[data-plan-panel]'));
  planBtns.forEach(b => b.addEventListener('click', () => {
    planBtns.forEach(x => x.classList.toggle('active', x === b));
    planPanels.forEach(p => p.classList.toggle('active', p.dataset.planPanel === b.dataset.plan));
  }));

  // ── 6. 실시간 참여(SSE) & QR & 강사 관리자 기능 ──────────────────────────
  function applyLiveSnapshot(snap) {
    latestSnapshot = snap;
    document.getElementById('oxLiveBadge').textContent = `참여자 ${snap.participantCount}명`;
    document.getElementById('qaHudCount').textContent = String(snap.questions.filter(q => !q.answered).length);

    // OX 투표율 게이지 업데이트
    ['q1', 'q2', 'q3', 'q4'].forEach(qId => {
      const counts = snap.ox?.[qId] || { O: 0, X: 0 };
      const total = counts.O + counts.X;
      const pctO = total ? Math.round((counts.O / total) * 100) : 0;
      const pctX = total ? 100 - pctO : 0;
      const lblO = document.getElementById(`oxLblO_${qId}`);
      const lblX = document.getElementById(`oxLblX_${qId}`);
      const barO = document.getElementById(`oxBarO_${qId}`);
      const barX = document.getElementById(`oxBarX_${qId}`);
      if (lblO) lblO.textContent = `O · ${counts.O}명 (${pctO}%)`;
      if (lblX) lblX.textContent = `X · ${counts.X}명 (${pctX}%)`;
      if (barO) barO.style.width = `${pctO}%`;
      if (barX) barX.style.width = `${pctX}%`;
    });

    // Slide 05 지원 방향 미니 설문
    const tp = snap.trackPoll || { publicOnly: 0, simultaneous: 0, privateOnly: 0, undecided: 0 };
    const tpTotal = tp.publicOnly + tp.simultaneous + tp.privateOnly + tp.undecided;
    document.getElementById('trackPollTotal').textContent = `응답 ${tpTotal}명`;
    const pct = n => tpTotal ? Math.round((n / tpTotal) * 100) : 0;
    document.getElementById('tpPublic').style.width = `${pct(tp.publicOnly)}%`;
    document.getElementById('tpPublicTxt').textContent = `${pct(tp.publicOnly)}%`;
    document.getElementById('tpSimul').style.width = `${pct(tp.simultaneous)}%`;
    document.getElementById('tpSimulTxt').textContent = `${pct(tp.simultaneous)}%`;
    document.getElementById('tpPrivate').style.width = `${pct(tp.privateOnly)}%`;
    document.getElementById('tpPrivateTxt').textContent = `${pct(tp.privateOnly)}%`;
    document.getElementById('tpUndecided').style.width = `${pct(tp.undecided)}%`;
    document.getElementById('tpUndecidedTxt').textContent = `${pct(tp.undecided)}%`;

    // Slide 11 공고문 급소 체크리스트
    document.getElementById('chkRespBadge').textContent = `응답자 ${snap.checklistRespondents}명`;
    const maxChk = Math.max(1, ...(snap.checklistCounts || [0]));
    (snap.checklistCounts || []).forEach((cnt, idx) => {
      const pill = document.getElementById(`chkCnt${idx}`);
      if (pill) pill.textContent = `${cnt}명`;
      if (chkItems[idx]) chkItems[idx].classList.toggle('hot', cnt > 0 && cnt === maxChk);
    });

    // Slide 15 한 줄 답변 키워드 (XSS 안전 DOM 생성)
    const notesList = document.getElementById('liveNotesList');
    document.getElementById('liveNotesCount').textContent = `${snap.interviewNotes.length}건`;
    notesList.innerHTML = '';
    if (snap.interviewNotes.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'font-size:12px;color:#64748B;padding:10px 4px;';
      empty.textContent = '아직 등록된 한 줄 키워드가 없습니다.';
      notesList.appendChild(empty);
    } else {
      snap.interviewNotes.forEach(item => {
        const div = document.createElement('div');
        div.className = 'live-note-item';
        const meta = document.createElement('div');
        meta.className = 'live-note-meta';
        meta.textContent = `${item.questionCat} · ${item.createdAt}`;
        const body = document.createElement('div');
        body.textContent = item.text;
        div.append(meta, body);
        notesList.appendChild(div);
      });
    }

    // Q&A 모달 목록 (XSS 안전)
    const qaList = document.getElementById('qaList');
    qaList.innerHTML = '';
    if (snap.questions.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'font-size:13px;color:#64748B;text-align:center;padding:24px;';
      empty.textContent = '아직 도착한 익명 질문이 없습니다.';
      qaList.appendChild(empty);
    } else {
      snap.questions.forEach(q => {
        const row = document.createElement('div');
        row.className = `q-item ${q.answered ? 'done' : ''}`;
        const left = document.createElement('div');
        const txt = document.createElement('div');
        txt.className = 'q-item-txt';
        txt.textContent = q.text;
        const meta = document.createElement('div');
        meta.className = 'q-item-meta';
        meta.textContent = `${q.createdAt} · ${q.answered ? '답변 완료' : '대기 중'}`;
        left.append(txt, meta);

        const right = document.createElement('div');
        right.style.cssText = 'display:flex;gap:5px;flex-shrink:0;';
        const doneBtn = document.createElement('button');
        doneBtn.type = 'button';
        doneBtn.className = 'btn-sm';
        doneBtn.textContent = q.answered ? '되돌리기' : '완료';
        doneBtn.addEventListener('click', () => adminPost('/api/admin/toggle-question', { id: q.id }));
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-sm';
        delBtn.textContent = '삭제';
        delBtn.addEventListener('click', () => adminPost('/api/admin/delete-question', { id: q.id }));
        right.append(doneBtn, delBtn);

        row.append(left, right);
        qaList.appendChild(row);
      });
    }

    // Slide 21 설문 요약
    const sv = snap.survey || { total: 0, average: 0, comments: [] };
    document.getElementById('surveyLiveBadge').textContent = `설문 ${sv.total}명 · 평균 ${sv.average}`;
    document.getElementById('surveySummaryText').textContent = sv.total > 0
      ? `총 ${sv.total}명 응답 · 평균 만족도 ${sv.average} / 5.0점 · 한 줄 소감 ${sv.comments.length}건 (아래 [집계 저장]으로 다운로드)`
      : '아직 제출된 설문이 없습니다. 종료 전 [집계 저장]으로 CSV/JSON을 보관하거나 캡처하세요.';

    document.getElementById('toggleAcceptBtn').textContent = snap.acceptingResponses ? '응답 접수 일시중지' : '응답 접수 다시 열기';

    // 스크린 캡처용 요약 카드 실시간 업데이트 (XSS 안전 DOM 생성)
    const setTileLines = (id, title, lines) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = '';
      const st = document.createElement('strong');
      st.textContent = title;
      el.appendChild(st);
      lines.forEach(line => {
        const d = document.createElement('div');
        d.textContent = line;
        el.appendChild(d);
      });
    };
    document.getElementById('capParticipantBadge').textContent = `고유 참여자 ${snap.participantCount}명`;
    setTileLines('capOxTile', 'OX 퀴즈 집계', ['q1', 'q2', 'q3', 'q4'].map((k, i) => `Q${i + 1}: O ${snap.ox?.[k]?.O || 0} / X ${snap.ox?.[k]?.X || 0}`));
    setTileLines('capTrackTile', `지원 방향 설문 (${tpTotal}명)`, [
      `공립 단독: ${tp.publicOnly}명 (${pct(tp.publicOnly)}%)`,
      `동시지원: ${tp.simultaneous}명 (${pct(tp.simultaneous)}%)`,
      `사립 단독: ${tp.privateOnly}명 (${pct(tp.privateOnly)}%)`,
      `탐색 중: ${tp.undecided}명 (${pct(tp.undecided)}%)`
    ]);
    const chkRanked = (snap.checklistCounts || []).map((c, idx) => ({ idx: idx + 1, c })).sort((a, b) => b.c - a.c).slice(0, 3);
    setTileLines('capChkTile', `공고문 급소 TOP 3 (${snap.checklistRespondents}명)`, chkRanked.map(x => `${x.idx}번 항목: ${x.c}명`));
    setTileLines('capSurveyTile', '마무리 설문 · 질문', [
      `만족도: ${sv.average} / 5.0 (${sv.total}명)`,
      `한 줄 키워드: ${snap.interviewNotes.length}건`,
      `익명 질문(Q&A): ${snap.questions.length}건`
    ]);
  }

  async function adminPost(url, payload) {
    if (!adminPin) {
      openModal('exportModal');
      showToast('강사 PIN을 먼저 입력해 주세요.');
      return null;
    }
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-pin': adminPin },
      body: JSON.stringify(payload || {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(data.error || '권한 오류'); return null; }
    return data;
  }

  document.getElementById('verifyPinBtn').addEventListener('click', async () => {
    const candidate = document.getElementById('adminPinInput').value.trim();
    const res = await fetch('/api/admin/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-pin': candidate }
    });
    if (res.ok) {
      adminPin = candidate;
      document.getElementById('adminPinStatus').textContent = '✅ 강사 인증 완료 (다운로드/초기화/질문 관리 가능)';
      document.getElementById('adminPinStatus').style.color = '#047857';
      showToast('강사 PIN 인증 성공!');
    } else {
      document.getElementById('adminPinStatus').textContent = '❌ PIN이 일치하지 않습니다. 서버 콘솔을 확인하세요.';
      document.getElementById('adminPinStatus').style.color = '#E11D48';
    }
  });

  // 보안 강화: PIN을 URL 쿼리가 아닌 HTTP 헤더(x-admin-pin)로 전송 후 Blob 다운로드
  async function downloadProtectedFile(endpoint, filename) {
    if (!adminPin) { showToast('먼저 강사 PIN을 입력하고 확인해 주세요.'); return; }
    try {
      const res = await fetch(`${endpoint}?year=${encodeURIComponent(ACTIVE_YEAR)}`, {
        method: 'GET',
        headers: { 'x-admin-pin': adminPin }
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || '다운로드 권한 오류');
        return;
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 1000);
      showToast('집계 파일이 다운로드되었습니다!');
    } catch {
      showToast('다운로드 중 오류가 발생했습니다.');
    }
  }

  document.getElementById('dlCsvBtn').addEventListener('click', () => {
    const stamp = new Date().toISOString().slice(0, 10);
    downloadProtectedFile('/api/admin/export.csv', `private-exam-poll-${ACTIVE_YEAR}-${stamp}.csv`);
  });
  document.getElementById('dlJsonBtn').addEventListener('click', () => {
    const stamp = new Date().toISOString().slice(0, 10);
    downloadProtectedFile('/api/admin/export.json', `private-exam-poll-${ACTIVE_YEAR}-${stamp}.json`);
  });
  document.getElementById('toggleAcceptBtn').addEventListener('click', async () => {
    const next = !(latestSnapshot?.acceptingResponses ?? true);
    const ok = await adminPost('/api/admin/toggle-accepting', { accepting: next });
    if (ok) showToast(next ? '응답 접수가 열렸습니다.' : '응답 접수가 일시중지되었습니다.');
  });
  document.getElementById('resetLiveBtn').addEventListener('click', async () => {
    if (!confirm('메모리에 있는 모든 실시간 응답을 즉시 삭제(초기화)할까요?')) return;
    const ok = await adminPost('/api/admin/reset', {});
    if (ok) showToast('모든 응답이 초기화되었습니다.');
  });

  // 서버 정보 및 QR 연결 (입장 코드 자동 포함 + 오프라인 로드 실패 폴백)
  const qrImg = document.getElementById('qrImage');
  const qrFallback = document.getElementById('qrFallback');
  qrImg.addEventListener('error', () => {
    qrImg.style.display = 'none';
    qrFallback.classList.add('show');
  });

  fetch('/api/info')
    .then(r => r.json())
    .then(info => {
      const qrYear = urlYear || info.defaultYear || ACTIVE_YEAR;
      joinUrl = `${info.lanJoinUrl}?year=${qrYear}&room=${encodeURIComponent(info.roomCode)}`;
      document.getElementById('qrRoomCode').textContent = info.roomCode;
      document.getElementById('qrJoinUrl').textContent = joinUrl;
      document.getElementById('openJoinPreview').href = `/join?year=${qrYear}&room=${encodeURIComponent(info.roomCode)}`;
      qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(joinUrl)}`;
    })
    .catch(() => {
      document.getElementById('qrJoinUrl').textContent = '실시간 서버(node server.js)가 실행되지 않았습니다.';
      qrImg.style.display = 'none';
      qrFallback.classList.add('show');
    });

  // SSE 실시간 구독
  function connectStream() {
    try {
      const es = new EventSource('/api/stream');
      es.onmessage = e => {
        try { applyLiveSnapshot(JSON.parse(e.data)); } catch {}
      };
      es.onerror = () => { es.close(); setTimeout(connectStream, 3000); };
    } catch {}
  }

  loadYearData();
  connectStream();
  showSlide(0);
})();
