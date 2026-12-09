// 主线程确认后异步读取文件；Worker 负责解析和逐行验证，不执行任何上传。
// 回传已验证的规范行和摘要；错误以纯文本形式显示。
import { parseLocalImport } from './metadata.js';

function summaryOf(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { declaredFormat: null, fieldNames: [] };
  const declaredFormat = ['json', 'jsonl', 'csv'].includes(payload.format) ? payload.format : null;
  const rows = Array.isArray(payload.rows) ? payload.rows : Array.isArray(payload.points) ? payload.points : Array.isArray(payload.panoramas) ? payload.panoramas : Array.isArray(payload.customCoordinates) ? payload.customCoordinates : null;
  const first = Array.isArray(rows) && rows[0] && typeof rows[0] === 'object' && !Array.isArray(rows[0]) ? rows[0] : null;
  return { declaredFormat, fieldNames: first ? Object.keys(first).slice(0, 32) : [] };
}

self.onmessage = (event) => {
  const { jobId, text, options } = event.data || {};
  if (typeof jobId !== 'number' || typeof text !== 'string') {
    self.postMessage({ jobId, ok: false, error: '本地导入任务格式无效' });
    return;
  }
  try {
    const result = parseLocalImport(text, options || {});
    self.postMessage({
      jobId, ok: true, rows: result.rows, inputCount: result.inputCount, duplicateCount: result.duplicateCount,
      headingNormalized: result.headingNormalized || 0, summary: summaryOf(result.payload),
    });
  } catch (error) {
    self.postMessage({ jobId, ok: false, error: String(error?.message || '数据验证失败') });
  }
};
