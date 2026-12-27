// 도구 5종의 JSON Schema 정의 (서버 내부 엄격 검증 + Gemini function calling 선언 공용)
import { EVENT_TYPES, EVENT_INPUT_SCHEMA } from "./events.js";
import { SEARCHABLE_TYPES } from "./search.js";

const DATE_PATTERN = "^\\d{4}-\\d{2}-\\d{2}$";
const TIME_PATTERN = "^([01]\\d|2[0-3]):[0-5]\\d$";

const PATCH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    startAt: { type: "string", description: "바꿀 시작 시각 ISO 8601 (예: 2026-12-27T04:00)" },
    endAt: { type: "string", description: "sleep: 바꿀 종료 시각" },
    method: EVENT_INPUT_SCHEMA.properties.method,
    amountMl: EVENT_INPUT_SCHEMA.properties.amountMl,
    durationMin: EVENT_INPUT_SCHEMA.properties.durationMin,
    amountText: EVENT_INPUT_SCHEMA.properties.amountText,
    text: EVENT_INPUT_SCHEMA.properties.text,
    kind: EVENT_INPUT_SCHEMA.properties.kind,
    valueC: EVENT_INPUT_SCHEMA.properties.valueC,
    name: EVENT_INPUT_SCHEMA.properties.name,
    title: EVENT_INPUT_SCHEMA.properties.title,
    note: EVENT_INPUT_SCHEMA.properties.note,
  },
};

export const TOOL_DEFINITIONS = [
  {
    name: "log_events",
    description:
      "사용자의 자유 문장(또는 음성)에서 육아 기록을 뽑아 구조화해 저장한다. 한 문장에 여러 사건이 있으면 전부 넣는다. " +
      "종류: feed(수유: 분유 amountMl / 모유 durationMin), food(이유식), sleep(수면: startAt+endAt), diaper(기저귀), " +
      "temperature(체온), medication(약), vaccination(예방접종), milestone(첫 순간), symptom(증상), memo(메모). " +
      "날짜·시간은 반드시 ISO 8601(KST +09:00)로 계산해 startAt에 넣는다.",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["events"],
      properties: {
        events: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: EVENT_INPUT_SCHEMA,
          description: "문장에서 추출한 이벤트 목록(모든 사건을 빠짐없이)",
        },
      },
    },
  },
  {
    name: "get_summary",
    description:
      "기간 요약을 코드로 계산해 돌려준다. 합계·횟수·평균 수유 간격·전일/전주 대비 증감은 전부 이 도구의 결과값이다. " +
      "사용자가 오늘/어제/이번 주 기록의 양·횟수·평균·비교를 물으면 반드시 이 도구를 쓴다. period=day는 하루, week는 기준일 포함 최근 7일.",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["period"],
      properties: {
        period: { type: "string", enum: ["day", "week"], description: "day: 하루 요약, week: 최근 7일 요약" },
        date: {
          type: "string",
          pattern: DATE_PATTERN,
          description: "기준 날짜 YYYY-MM-DD (KST). day는 그 날, week는 이 날을 끝으로 하는 7일. 생략하면 오늘.",
        },
        compare: {
          type: "string",
          enum: ["auto", "prev_day", "prev_week", "none"],
          description: "auto(기본): day→어제(오늘이면 어제 같은 시각까지), week→지난 7일. none이면 비교 생략.",
        },
      },
    },
  },
  {
    name: "build_doctor_note",
    description:
      "병원 방문 전 문진표 1장을 만든다. 최근 N일(1~14, 기본 7일)의 날짜별 타임라인·수유/수면/기저귀/체온 합계·복용 약·첫 순간·증상 메모를 정리한 텍스트와 요약 수치를 돌려준다. " +
      "사용자가 병원·문진표·진료 기록 정리를 요청하면 이 도구를 쓴다.",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        days: { type: "integer", minimum: 1, maximum: 14, description: "문진 기간(일). 기본 7, 최대 14" },
        endDate: { type: "string", pattern: DATE_PATTERN, description: "기준 마지막 날짜 YYYY-MM-DD. 생략하면 오늘." },
      },
    },
  },
  {
    name: "search_memories",
    description:
      "기록(첫 순간·메모·증상·이유식·약·예방접종)에서 키워드 BM25 + 의미 임베딩 하이브리드로 검색한다. " +
      "사용자가 '처음 뒤집은 날 언제?', '처음 웃은 날', '그때 메모'처럼 과거 기록을 찾으면 쓴다.",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: { type: "string", minLength: 1, maxLength: 60, description: "찾을 내용(핵심 구절)" },
        types: {
          type: "array",
          maxItems: 6,
          items: { type: "string", enum: SEARCHABLE_TYPES },
          description: "검색 범위(생략하면 전체). 예: [\"milestone\"]",
        },
        from: { type: "string", pattern: DATE_PATTERN, description: "이 날짜 이후(YST)" },
        to: { type: "string", pattern: DATE_PATTERN, description: "이 날짜 이전(포함)" },
        limit: { type: "integer", minimum: 1, maximum: 10, description: "결과 최대 개수(기본 5)" },
      },
    },
  },
  {
    name: "edit_event",
    description:
      "잘못 기록된 이벤트를 수정하거나 삭제한다. eventId가 있으면 그 기록을, 없으면 lookup(종류·날짜·HH:mm)으로 찾는다. " +
      "lookup에 맞는 기록이 여러 건이면 AMBIGUOUS_MATCH 와 후보 목록을 돌려주니 eventId로 다시 호출한다. " +
      "수정은 patch에 바꿀 필드만 넣는다(예: amountMl 90→100). 삭제는 patch 없이 action=delete.",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["update", "delete"], description: "update: 수정, delete: 삭제" },
        eventId: { type: "string", minLength: 3, maxLength: 40, pattern: "^[A-Za-z0-9_\\-]+$", description: "대상 이벤트 id(최근 기록 목록에 있음)" },
        lookup: {
          type: "object",
          additionalProperties: false,
          properties: {
            type: { type: "string", enum: EVENT_TYPES, description: "이벤트 종류로 찾기" },
            date: { type: "string", pattern: DATE_PATTERN, description: "날짜 YYYY-MM-DD (KST). 생략하면 오늘." },
            time: { type: "string", pattern: TIME_PATTERN, description: "시작 시각 HH:mm (KST)" },
            withinMinutes: { type: "integer", minimum: 0, maximum: 180, description: "time 과의 허용 차이(분). 기본 15" },
            latest: { type: "boolean", description: "여러 건이면 가장 최근 1건을 고른다" },
          },
        },
        patch: PATCH_SCHEMA,
      },
    },
  },
];

export const TOOL_SCHEMAS = Object.fromEntries(TOOL_DEFINITIONS.map((t) => [t.name, t.schema]));
export const TOOL_NAMES = TOOL_DEFINITIONS.map((t) => t.name);
