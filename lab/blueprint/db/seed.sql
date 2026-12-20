-- Called inside a transaction in the generated Lab's own schema only.
TRUNCATE requests, activity, tasks, posts, members RESTART IDENTITY;
INSERT INTO members(name,email,team,created_at)
SELECT (ARRAY['한지우','이도윤','윤서아','김하늘','조은재','최여름','박서준','신지호','정다은','강태오','서민서','장유진','문지민','하서연','이재희','송서진','정유나','남민재','김서윤','차주원','고민아','조다빈','류시우','임다정'])[(i-1)%24+1]
         || CASE WHEN i>24 THEN ' '||i ELSE '' END,
       'user'||lpad(i::text,5,'0')||'@example.invalid',
       (ARRAY['프로덕트','디자인','엔지니어링','운영'])[(i-1)%4+1], now() - (i||' days')::interval
FROM generate_series(1, :members) i;

INSERT INTO tasks(title,state,owner_id,due,updated_at)
SELECT (ARRAY['모바일 내비게이션 검토','회원 검색 조건 정리','API 오류 문구 수정','공유 링크 동작 확인','대시보드 접근성 점검','릴리스 노트 작성','신규 회원 안내 개선','결제 화면 회귀 테스트','배송 일정 표시 조정','스테이징 빌드 확인','쿼리 실행 계획 검토','로그 보관 정책 문서화','수신함 필터 적용','보고서 내보내기','화면 크기별 QA','오류 알림 설정','빈 화면 문구 점검','고객 의견 분류','활동 기록 정리'])[(i-1)%19+1],
       CASE WHEN i%13<6 THEN 'done' WHEN i%13<10 THEN 'doing' ELSE 'todo' END,
       (i-1)%:members+1, current_date+((i*7-1)%17)-1,
       now()-((i*i::bigint%9+i%3)||' days')::interval - (i%400||' minutes')::interval
FROM generate_series(1, :tasks) i;

INSERT INTO posts(title,body,author,updated_at)
SELECT (ARRAY['금요일 배포 범위를 확정했습니다','사용성 테스트 참여 안내','회원 화면 QA 체크리스트','장애 대응 연락망 업데이트','다음 스프린트 제안','디자인 리뷰 회의록','개발 환경 시작 방법'])[(i-1)%7+1],
       (ARRAY['배포 전에 각자 담당한 항목을 확인하고 업무 보드의 상태를 갱신해 주세요.','목요일 오후 3시에 온라인으로 진행합니다. 참여할 분은 운영팀에 연락해 주세요.','검색 결과가 없는 경우와 좁은 화면에서 편집하는 경우를 함께 확인합니다.','새로운 당직 일정을 팀 공유 문서에 반영했습니다.','다음 주에는 자주 사용하는 화면의 응답 시간을 먼저 살펴봅니다.','버튼의 순서를 통일하고 저장 후 안내 문구를 줄이기로 했습니다.','프로젝트 최상위 폴더에서 npm run lab:start를 실행해 주세요.'])[(i-1)%7+1],
       (ARRAY['한지우','윤서아','조은재','이도윤'])[(i-1)%4+1],now()-(i||' hours')::interval
FROM generate_series(1,31) i;
INSERT INTO activity(message,created_at) VALUES
 ('윤서아 님이 디자인 리뷰 회의록을 올렸습니다.',now()-interval '2 hours'),
 ('이도윤 님이 공유 링크 동작 확인을 완료했습니다.',now()-interval '48 minutes'),
 ('한지우 님이 API 오류 문구 수정을 시작했습니다.',now()-interval '14 minutes');
