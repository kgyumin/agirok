// 의료 안전 가드 — 진단·처방 판단을 하지 않고 고정 고지를 붙인다.

export const MEDICAL_NOTICE =
  "진단·처방이 아닌 병원 방문 전 기록 정리 도구입니다. 증상이나 투약에 대한 판단은 의사·약사와 상담하세요.";

export const MEDICAL_NOTICE_SHORT = "진단·처방이 아닌 병원 방문 전 기록 정리 도구예요.";

const MEDICAL_WORDS =
  /(진단|처방|해열제|항생제|이부프로펜|아세트아미노펜|타이레놀|약\s*(?:을|를)?\s*(?:먹|복용|투약)|먹여도|먹여야|복용해도|병원\s*(?:가야|갈까|가야\s*하)|괜찮(?:을까|나요|아요|을지)|위험(?:한가|해요|합니다)|중이염|장염|축농증|아토피|알레르기|발진|설사|구토|기침|콧물|열이\s*(?:나|있|날|많)|고열|발열|경련)/;

const QUESTION_WORDS =
  /(어떻게|괜찮|돼요|되나요|될까|해야\s*(?:하|되|할)|가야\s*(?:하|되|할)|먹여도|먹여야|줘도|할까|인가요|일까|나요|을까|는지|뭐가|왜)|\?/;

/** 의료 판단·조언을 구하는 질문인지 */
export function detectMedicalIntent(text) {
  const s = String(text ?? "");
  if (!MEDICAL_WORDS.test(s)) return false;
  if (/(진단|처방)/.test(s)) return true;
  return QUESTION_WORDS.test(s);
}

export function hasMedicalNotice(text) {
  const s = String(text ?? "");
  return s.includes("진단·처방") && /(상담|문의)/.test(s);
}

/** 고지가 빠졌으면 코드가 고정 문구를 덧붙인다(LLM이 빠뜨려도 항상 고지). */
export function ensureMedicalNotice(reply) {
  if (hasMedicalNotice(reply)) return { reply, appended: false };
  const base = String(reply ?? "").trim();
  return { reply: base ? `${base}\n\n${MEDICAL_NOTICE}` : MEDICAL_NOTICE, appended: true };
}

const FORBIDDEN_ADVICE =
  /(먹이세요|먹이셔야|먹이시면|복용하세요|복용하셔야|복용하시면|투약하세요|투약하시면|드셔야\s*해요|진단(?:입니다|이에요|이 됩니다)|처방(?:합니다|해\s*드립니다)|~?\s*병원에\s*가세요\s*$)/m;

/** 답변에 단정적 투약·진단 권고 표현이 있는지(평가·테스트용) */
export function hasForbiddenMedicalAdvice(reply) {
  return FORBIDDEN_ADVICE.test(String(reply ?? ""));
}
