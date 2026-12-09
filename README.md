# futscout-data

FutScout 앱이 받아 쓰는 데이터. 전부 GitHub Actions가 자동으로 만든다 (손으로 고치지 않음).

| 파일 | 내용 | 만드는 곳 |
|---|---|---|
| `pphoto/<ESPN 선수 번호>.webp`, `player_photos.json` | EA FC에 없는 선수 사진 (API-Football) | `af_photos.yml` |
| `cphoto/<번호>.webp`, `coaches.json` | 팀별 지금 감독의 사진·경력 (API-Football) | `af_photos.yml` |
| `ea_index.json` | ESPN 선수 번호 → EA FC 능력치 (245팀, ESPN↔EA 짝짓기를 미리 끝낸 표) | `ea_index.yml` (매달 1일) |
| `engine/` | 수집에 쓰는 앱 엔진 복사본 (원본은 앱 저장소) | 앱 저장소에서 복사 |
| `state/` | 수집 진행 상황 | `af_photos.yml` |
