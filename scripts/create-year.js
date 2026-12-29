/**
 * =============================================================================
 * 새 학년도 데이터 파일 생성 도우미 (scripts/create-year.js)
 * 사용법: npm run new-year 2028
 * -----------------------------------------------------------------------------
 * 1) data/ 폴더에서 가장 최근 연도 JSON을 찾아 새 연도 파일로 복사합니다.
 * 2) 기본 연도 숫자(schoolYear, academicYearLabel, updatedAt)를 자동 갱신합니다.
 * 3) 최신 자료 검색 시 바로 복사해 쓸 수 있는 4개 교육청 검색어 목록을 출력합니다.
 * =============================================================================
 */

const fs = require('fs');
const path = require('path');

const targetYear = process.argv[2];
if (!/^[0-9]{4}$/.test(targetYear || '')) {
  console.error('❌ 사용법: npm run new-year <학년도4자리>  (예: npm run new-year 2028)');
  process.exit(1);
}

const dataDir = path.join(__dirname, '..', 'data');
const existingYears = fs.readdirSync(dataDir)
  .filter(f => /^[0-9]{4}\.json$/.test(f))
  .map(f => f.replace('.json', ''))
  .sort((a, b) => Number(b) - Number(a));

if (existingYears.length === 0) {
  console.error('❌ data/ 폴더에 기준이 될 기존 JSON 파일이 없습니다.');
  process.exit(1);
}

const targetPath = path.join(dataDir, `${targetYear}.json`);
if (fs.existsSync(targetPath)) {
  console.error(`❌ 이미 data/${targetYear}.json 파일이 존재합니다. 덮어쓰기를 방지하기 위해 중단합니다.`);
  process.exit(1);
}

const baseYear = existingYears[0];
const basePath = path.join(dataDir, `${baseYear}.json`);
const baseData = JSON.parse(fs.readFileSync(basePath, 'utf8'));

const prevYearNum = Number(targetYear) - 1;
const today = new Date().toISOString().slice(0, 10);

// 메타 정보 자동 갱신
baseData.meta.schoolYear = Number(targetYear);
baseData.meta.academicYearLabel = `${targetYear}학년도`;
baseData.meta.updatedAt = today;
baseData.meta.noticeRef = `부산광역시교육청 ${targetYear}학년도 공고 (확인 필요)`;
if (baseData.educationOfficePolicy) {
  baseData.educationOfficePolicy.year = prevYearNum;
}

fs.writeFileSync(targetPath, JSON.stringify(baseData, null, 2) + '\n', 'utf8');

console.log('===================================================================');
console.log(`✅ data/${targetYear}.json 초안이 생성되었습니다! (기준: data/${baseYear}.json)`);
console.log('-------------------------------------------------------------------');
console.log('📌 아래 검색어로 4개 지역 공식 공고(공·사립)를 확인해 수치를 교체하세요:');
console.log(`  1. ${targetYear}학년도 부산광역시교육청 중등교사 임용시험 공고 사립 위탁 경쟁률`);
console.log(`  2. ${targetYear}학년도 서울특별시교육청 중등교사 임용시험 공립 사립 위탁 경쟁률`);
console.log(`  3. ${targetYear}학년도 경상남도교육청 중등교사 임용시험 공립 사립 위탁 경쟁률`);
console.log(`  4. ${targetYear}학년도 울산광역시교육청 중등교사 임용시험 공립 사립 위탁 경쟁률`);
console.log(`  5. ${prevYearNum}년 부산광역시교육청 주요업무계획 4대 역점과제`);
console.log('-------------------------------------------------------------------');
console.log(`▶ 수정 완료 후 검증: npm run validate`);
console.log('===================================================================');
