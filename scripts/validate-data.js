/**
 * =============================================================================
 * 연도별 데이터 파일 자동 검증기 (scripts/validate-data.js)
 * 사용법: npm run validate
 * -----------------------------------------------------------------------------
 * 배포 전 data/*.json 파일의 문법 오류, 필수 필드 누락, 숫자 타입을 검사합니다.
 * =============================================================================
 */

const fs = require('fs');
const path = require('path');

const dataDir = path.join(__dirname, '..', 'data');
const files = fs.readdirSync(dataDir).filter(f => /^[0-9]{4}\.json$/.test(f)).sort();

if (files.length === 0) {
  console.error('❌ data/ 폴더에 연도별 JSON 파일이 없습니다.');
  process.exit(1);
}

let hasError = false;

for (const file of files) {
  const fullPath = path.join(dataDir, file);
  const errors = [];
  let data;

  try {
    data = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  } catch (err) {
    console.error(`❌ [${file}] JSON 문법 오류: ${err.message}`);
    hasError = true;
    continue;
  }

  // 필수 최상위 섹션 검사
  const requiredSections = [
    'meta', 'coverStats', 'oxQuiz', 'busanMarket',
    'regionComparison', 'lawUpdate', 'tracks', 'timeline',
    'checklistItems', 'educationOfficePolicy', 'links'
  ];
  for (const key of requiredSections) {
    if (!data[key]) errors.push(`필수 섹션 누락: ${key}`);
  }

  // 메타 연도와 파일명 일치 검사
  const fileYear = Number(file.replace('.json', ''));
  if (data.meta?.schoolYear !== fileYear) {
    errors.push(`meta.schoolYear(${data.meta?.schoolYear})가 파일명(${fileYear})과 다릅니다.`);
  }

  // OX 퀴즈 4문항 검사
  if (!Array.isArray(data.oxQuiz) || data.oxQuiz.length !== 4) {
    errors.push('oxQuiz는 4문항이어야 합니다.');
  }

  // 4개 지역 비교 검사 (부산·서울·경남·울산)
  if (!Array.isArray(data.regionComparison) || data.regionComparison.length < 2) {
    errors.push('regionComparison은 최소 2개 이상 지역이 필요합니다.');
  } else {
    data.regionComparison.forEach((r, idx) => {
      if (typeof r.publicSelected !== 'number' || typeof r.selected !== 'number') {
        errors.push(`regionComparison[${idx}](${r.region})의 publicSelected/selected는 숫자여야 합니다.`);
      }
    });
  }

  // 체크리스트 7항목 검사
  if (!Array.isArray(data.checklistItems) || data.checklistItems.length !== 7) {
    errors.push('checklistItems는 7개 항목이어야 합니다.');
  }

  if (errors.length > 0) {
    hasError = true;
    console.error(`❌ [${file}] 검증 실패:`);
    errors.forEach(e => console.error(`   - ${e}`));
  } else {
    console.log(`✅ [${file}] 검증 통과 (${data.meta.academicYearLabel} · 비교 지역 ${data.regionComparison.length}곳)`);
  }
}

if (hasError) {
  process.exit(1);
} else {
  console.log('🎉 모든 연도 데이터 파일이 배포 가능한 상태입니다!');
}
