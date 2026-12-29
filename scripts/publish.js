/**
 * =============================================================================
 * 원클릭 검증 + Git 커밋 + 상시 링크 자동 배포 스크립트 (scripts/publish.js)
 * 사용법: node scripts/publish.js "2028학년도 최신 자료 업데이트"
 * -----------------------------------------------------------------------------
 * 1) 먼저 scripts/validate-data.js로 모든 연도 JSON 데이터를 검증합니다.
 * 2) 변경 사항을 안전하게 스테이징(git add)하고 커밋(git commit)합니다.
 * 3) 원격 저장소(origin main)로 푸시하면 Render 상시 링크가 자동 재배포됩니다.
 * =============================================================================
 */

const { execFileSync } = require('child_process');
const path = require('path');

const rootDir = path.join(__dirname, '..');
const commitMsg = process.argv[2] || `특강 최신 자료 업데이트 (${new Date().toISOString().slice(0, 10)})`;

function run(cmd, args) {
  return execFileSync(cmd, args, { cwd: rootDir, stdio: 'inherit' });
}

try {
  console.log('1) 데이터 파일 무결성 검증 중...');
  run('node', ['scripts/validate-data.js']);

  console.log('\n2) 변경 사항 확인 및 커밋 중...');
  run('git', ['add', '.']);

  const status = execFileSync('git', ['status', '--porcelain'], { cwd: rootDir, encoding: 'utf8' }).trim();
  if (!status) {
    console.log('ℹ️ 변경된 파일이 없습니다. 이미 최신 상태입니다.');
    process.exit(0);
  }

  run('git', ['commit', '-m', commitMsg]);

  console.log('\n3) GitHub(origin main)로 푸시하여 상시 링크 자동 배포 시작...');
  run('git', ['push', 'origin', 'main']);

  console.log('\n🎉 푸시 완료! 연동된 Render 상시 링크가 1~2분 내로 자동 재배포됩니다.');
} catch (err) {
  console.error('\n❌ 배포 중 오류가 발생했습니다. Git 원격 저장소 연결 상태를 확인해 주세요.');
  process.exit(1);
}
