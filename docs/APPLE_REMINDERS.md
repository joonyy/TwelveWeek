# 아이폰에서 12주 실행 체크하기

주간 계획에서 춤 연습 두 번을 금요일과 일요일에 배치하면 아이폰의 `12주` 목록에 두 회차가 생긴다. 금요일 연습을 마치고 미리 알림에서 1회차를 체크하면 다음 동기화 때 금요일 실행 한 건이 기록된다. 주간 평가에서 그 결과를 볼 수 있다.

## 처음 연결할 때

1. 운영 웹과 API에 이 기능이 배포된 뒤 TwelveWeek 웹의 **계정 설정 → 아이폰 미리 알림**을 연다. 배포는 기존 GitHub Actions와 Render 절차를 따른다. [배포 기록과 확인 방법](DEPLOYMENT.md)
2. Mac에서 [Xcode 프로젝트](../apple/Reminders/TwelveWeekReminders.xcodeproj)를 연다. `TwelveWeekReminders` 앱 타깃의 **Signing & Capabilities → Team**에 본인 개발 계정을 선택한다. iOS 17 이상 아이폰을 연결하고 Xcode의 실행 대상으로 선택한 뒤 Run을 누른다. 아이폰에서 개발자 모드 또는 기기 신뢰를 요청하면 안내를 따른다.
3. 아이폰의 미리 알림에서 같은 개인 iCloud 계정에 일반 목록 `12주`와 `12주 보관`을 만든다. 설치한 **12주 미리 알림** 앱을 열어 **미리 알림 목록 불러오기**를 누르고 전체 접근을 허용한다. 실행 목록과 보관 목록에 각각 지정한 이름이 표시되는지 확인한다.
4. 웹에서 **1회용 연결 코드 발급**을 누르고, 10분 안에 연결 앱에 16자리 코드를 입력한 뒤 **연결**을 누른다. 첫 동기화도 함께 실행된다. 웹에서 **연결 상태 확인**을 누르면 기기 연결 여부와 마지막 목록 반영 시각을 볼 수 있다.
5. 아이폰 단축어에서 앱 동작 **12주 동기화**를 직접 실행해 본다. **자동화**에서 같은 동작으로 개인용 자동화 두 개를 만든다. 하나는 **앱 → 미리 알림 → 닫힐 때**, 다른 하나는 **특정 시간 → 매일 04:10**이다. 두 자동화에 **즉시 실행**을 선택한다. 위젯에서만 체크한 날은 시간 자동화가 기록을 보낸다. [Apple 개인용 자동화 안내](https://support.apple.com/ko-kr/guide/shortcuts/apd602971e63/ios)

연결 앱이 EventKit에서 원래 체크 시각을 읽고 단축어에 동기화 동작을 제공한다. 기기 인증값은 아이폰 키체인에 저장한다. 무료 Apple 계정의 **Personal Team**으로 설치하면 프로비저닝 프로파일이 발급 7일 후 만료되므로 계속 쓰려면 Xcode에서 다시 빌드해 설치해야 한다. [Apple 개발자 계정과 기기 테스트 조건](https://developer.apple.com/help/account/basics/about-your-developer-account)

## 체크와 회고

- 활성 주기의 이번 주에 날짜를 잡은 필수 회차가 목록에 표시된다. 날짜와 시각은 TwelveWeek에서 편집한다. 폰에는 종일 항목으로 보내며 확실한 계획 시각은 메모에 표시한다. 추가 실행과 독서 기록을 먼저 입력해야 하는 회차는 웹에서 처리한다.
- 화요일 회차의 평가일은 한국시간 수요일 03:59:59까지다. 수요일 02:30에 체크하고 07:00에 전송해도 화요일 기록이 된다. 07:00에 처음 체크했다면 웹의 **주간 평가 → 아이폰 미리 알림 → 확인 필요**에서 원래 실행 시각을 입력하거나 **확인 종료**를 누른다.
- 인터넷 연결이 끊기면 기존 회차를 그대로 체크할 수 있다. 연결이 돌아온 뒤 다음 자동화 또는 **지금 동기화**에서 다시 전송한다. 이전 전송이 아직 진행 중이라는 메시지가 계속되면 2분 뒤 다시 실행한다.
- 이미 반영된 완료를 취소하려면 웹에서 해당 실행을 정정한다. 날짜를 옮기면 다음 동기화 때 같은 미리 알림이 이동한다. 미완료 회차는 원래 평가일 다음 날까지 남고, 이후 첫 정상 동기화 때 날짜를 해제해 보관 목록으로 옮긴다. 보류된 체크는 먼저 회고에서 확인한다.
- 폰에서 지운 항목을 다시 받으려면 **계정 설정 → 누락된 목록 복구**를 누르고 동기화한다. 개인 메모는 TwelveWeek가 작성한 대괄호 구역의 위나 아래에 적는다. 새 기기에서는 같은 iCloud 목록이 내려온 뒤 새 코드를 발급해 연결한다. 새 기기가 코드를 사용하면 이전 기기의 연결은 해제된다.

## 개발 검증 재개

Node.js 22.12 이상과 전용 PostgreSQL 테스트 DB를 사용한다. 웹과 API는 기존 `npm test`, `npm run test:api`, `npm run test:e2e`, `npm run build` 경로로 확인한다. API와 브라우저 테스트에 사용할 `TEST_DATABASE_URL`은 이름이 `_test`로 끝나는 폐기 가능한 DB를 가리켜야 한다. 브라우저 테스트는 시작 시 이 DB의 레코드를 지운다.

iOS 통합 테스트는 EventKit을 사용하는 시뮬레이터와 로컬 API를 연결한다. 별도 터미널에서 전용 로컬 테스트 DB를 지정해 다음 서버를 먼저 실행한다. 요청마다 시험용 프로필과 춤 연습 두 회차를 만든다.

```sh
DATABASE_SSL=false TEST_DATABASE_URL="$TW_IOS_TEST_DATABASE_URL" node tests/fixtures/reminders-ios.js
```

별도 시험용 시뮬레이터를 부팅하고 그 UDID를 `TW_SIMULATOR`에 지정한다. 아래 명령은 저장소 루트에서 실행한다.

```sh
TW_PROJECT=apple/Reminders/TwelveWeekReminders.xcodeproj
TW_DERIVED="$(mktemp -d)"
xcodebuild build -project "$TW_PROJECT" -scheme TwelveWeekReminders -configuration Debug \
  -destination "platform=iOS Simulator,id=$TW_SIMULATOR" -derivedDataPath "$TW_DERIVED"
xcrun simctl install "$TW_SIMULATOR" "$TW_DERIVED/Build/Products/Debug-iphonesimulator/TwelveWeekReminders.app"
xcrun simctl privacy "$TW_SIMULATOR" grant reminders com.joonyy.twelveweek.reminders
xcodebuild test -project "$TW_PROJECT" -scheme TwelveWeekReminders \
  -destination "platform=iOS Simulator,id=$TW_SIMULATOR" -derivedDataPath "$TW_DERIVED" -parallel-testing-enabled NO
```

시뮬레이터는 한국시간 02:30 완료, 서버 저장 직후 응답 유실과 재전송, 두 회차 중 한 건의 50% 점수, 웹 정정, 날짜 이동·보관·복원, 개인 메모 보존을 검사한다. 설치 후 실제 아이폰에서는 표준 미리 알림이나 위젯으로 한 건을 직접 체크한 뒤 앱을 닫았을 때의 반영과, 폰을 잠가 둔 동안 04:10 자동화 후의 마지막 반영 시각을 따로 확인한다.
