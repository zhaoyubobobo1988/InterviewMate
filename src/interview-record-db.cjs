const { DatabaseSync } = require('node:sqlite');

const SCHEMA_VERSION = 2;
const SCHEMA = `
  CREATE TABLE interviews (
    id TEXT PRIMARY KEY NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    elapsed_seconds INTEGER,
    charged_seconds INTEGER
  ) STRICT;
  CREATE INDEX interviews_started_at ON interviews (started_at DESC);

  CREATE TABLE questions (
    row_id INTEGER PRIMARY KEY,
    interview_id TEXT NOT NULL REFERENCES interviews (id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    question TEXT,
    transcript TEXT,
    asr_language TEXT,
    answer TEXT,
    presentation TEXT,
    status TEXT CHECK (status IN ('done', 'error', 'cancelled')),
    audio_path TEXT,
    audio_recorded_at TEXT,
    audio_bytes INTEGER CHECK (audio_bytes >= 0),
    UNIQUE (interview_id, id)
  ) STRICT;
`;

function interviewView(row) {
  return {
    id: row.id, startedAt: row.started_at, endedAt: row.ended_at ?? undefined,
    elapsedSeconds: row.elapsed_seconds ?? undefined, chargedSeconds: row.charged_seconds ?? undefined,
  };
}

class InterviewRecordDatabase {
  constructor(file, { initialize = false } = {}) {
    this.db = new DatabaseSync(file, { enableForeignKeyConstraints: true });
    try {
      if (initialize) this.transaction(() => {
        this.db.exec(SCHEMA);
        this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      });
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      if (version === 1) this.transaction(() => {
        this.db.exec(`ALTER TABLE questions ADD COLUMN asr_language TEXT;
                      ALTER TABLE questions ADD COLUMN presentation TEXT;
                      PRAGMA user_version = 2;`);
      });
      else if (version !== SCHEMA_VERSION) {
        throw new Error('本机面试记录数据库版本不受支持');
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close() { this.db.close(); }

  enableReviews() {
    this.db.exec('CREATE TABLE IF NOT EXISTS reviews (interview_id TEXT PRIMARY KEY NOT NULL REFERENCES interviews(id) ON DELETE CASCADE, body TEXT NOT NULL) STRICT');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS codex_threads (
        interview_id TEXT PRIMARY KEY NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
        thread_id TEXT UNIQUE NOT NULL, owner TEXT NOT NULL, model TEXT NOT NULL, effort TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS review_chat (
        seq INTEGER PRIMARY KEY, interview_id TEXT NOT NULL REFERENCES codex_threads(interview_id) ON DELETE CASCADE,
        question TEXT NOT NULL, answer TEXT NOT NULL
      ) STRICT;
    `);
  }

  thread(id) {
    return this.db.prepare('SELECT thread_id AS threadId, owner, model, effort FROM codex_threads WHERE interview_id = ?').get(id);
  }

  bindThread(id, { threadId, owner, model, effort }) {
    const saved = this.db.prepare(`INSERT INTO codex_threads (interview_id, thread_id, owner, model, effort)
      SELECT id, ?, ?, ?, ? FROM interviews WHERE id = ? AND ended_at IS NULL`).run(threadId, owner, model, effort ?? null, id);
    if (!saved.changes) throw new Error('本场面试已结束，无法关联 Codex 会话');
  }

  unbindThread(threadId) {
    this.db.prepare('DELETE FROM codex_threads WHERE thread_id = ?').run(threadId);
  }

  reviewChat(id) {
    return this.db.prepare('SELECT question, answer FROM review_chat WHERE interview_id = ? ORDER BY seq').all(id);
  }

  appendReview(id, threadId, question, answer) {
    const saved = this.db.prepare(`INSERT INTO review_chat (interview_id, question, answer)
      SELECT interview_id, ?, ? FROM codex_threads JOIN reviews USING(interview_id)
      WHERE interview_id = ? AND thread_id = ?`).run(question, answer, id, threadId);
    if (!saved.changes) throw new Error('面试记录已变更，追问未保存');
  }

  review(id) {
    return this.db.prepare('SELECT body FROM reviews WHERE interview_id = ?').get(id)?.body;
  }

  saveReview(id, body) {
    const saved = this.db.prepare('INSERT INTO reviews (interview_id, body) SELECT id, ? FROM interviews WHERE id = ? AND ended_at IS NOT NULL ON CONFLICT(interview_id) DO UPDATE SET body = excluded.body').run(body, id);
    if (!saved.changes) throw new Error('面试记录已变更，复盘未保存');
  }

  transaction(work) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  begin(id, startedAt) {
    return this.db.prepare(`
      INSERT INTO interviews (id, started_at) VALUES (?, ?)
      ON CONFLICT (id) DO NOTHING
    `).run(id, startedAt).changes !== 0;
  }

  finish(id, { endedAt, elapsedSeconds, chargedSeconds }) {
    return this.db.prepare(`
      UPDATE interviews SET ended_at = ?, elapsed_seconds = ?, charged_seconds = ? WHERE id = ?
    `).run(endedAt ?? null, elapsedSeconds ?? null, chargedSeconds ?? null, id).changes !== 0;
  }

  saveQuestion(interviewId, { id, text, transcript, asrLanguage, answer, presentation, status }, audio) {
    return this.db.prepare(`
      INSERT INTO questions (interview_id, id, question, transcript, asr_language, answer, presentation,
                             status, audio_path, audio_recorded_at, audio_bytes)
      SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM interviews WHERE id = ?
      ON CONFLICT (interview_id, id) DO UPDATE SET
        question = coalesce(excluded.question, question),
        transcript = coalesce(excluded.transcript, transcript),
        asr_language = coalesce(excluded.asr_language, asr_language),
        answer = coalesce(excluded.answer, answer),
        presentation = coalesce(excluded.presentation, presentation),
        status = coalesce(excluded.status, status),
        audio_path = coalesce(excluded.audio_path, audio_path),
        audio_recorded_at = coalesce(excluded.audio_recorded_at, audio_recorded_at),
        audio_bytes = coalesce(excluded.audio_bytes, audio_bytes)
    `).run(id, text ?? null, transcript ?? null, asrLanguage ?? null, answer ?? null,
      presentation ? JSON.stringify(presentation) : null, status ?? null,
      audio?.path ?? null, audio?.recordedAt ?? null, audio?.bytes ?? null, interviewId).changes !== 0;
  }

  list(local = false) {
    // Personal history shows a short opening line without loading every full interview.
    const summary = local ? `,
      (SELECT substr(coalesce(nullif(trim(transcript), ''), nullif(trim(question), '')), 1, 48)
       FROM questions WHERE interview_id = i.id AND (trim(transcript) <> '' OR trim(question) <> '')
       ORDER BY (json_extract(presentation, '$.speaker') IS 'interviewer') DESC, row_id LIMIT 1) AS preview,
      EXISTS(SELECT 1 FROM reviews WHERE interview_id = i.id) AS reviewed` : '';
    return this.db.prepare(`
      SELECT i.*, (SELECT count(*) FROM questions WHERE interview_id = i.id) AS question_count ${summary}
      FROM interviews i ORDER BY started_at DESC, rowid DESC
    `).all().map(row => ({
      ...interviewView(row), questionCount: row.question_count,
      ...(local && { preview: row.preview, hasReview: Boolean(row.reviewed) }),
    }));
  }

  get(id) {
    const interview = this.db.prepare('SELECT * FROM interviews WHERE id = ?').get(id);
    if (!interview) throw new Error('找不到该面试记录');
    const questions = this.db.prepare(`
      SELECT * FROM questions WHERE interview_id = ? ORDER BY row_id
    `).all(id).map(row => ({
      id: row.id, text: row.question ?? row.transcript ?? undefined,
      transcript: row.transcript ?? undefined, answer: row.answer ?? undefined, status: row.status ?? undefined,
      ...(row.asr_language && { asrLanguage: row.asr_language }),
      ...(row.presentation && { presentation: JSON.parse(row.presentation) }),
      audioPath: row.audio_path, audioRecordedAt: row.audio_recorded_at, audioBytes: row.audio_bytes,
    }));
    return { ...interviewView(interview), questions };
  }

  audioPath(interviewId, questionId) {
    return this.db.prepare('SELECT audio_path FROM questions WHERE interview_id = ? AND id = ?')
      .get(interviewId, questionId)?.audio_path;
  }

  audioPaths() {
    return new Set(this.db.prepare('SELECT audio_path FROM questions WHERE audio_path IS NOT NULL')
      .all().map(row => row.audio_path));
  }

  remove(id) {
    return this.transaction(() => {
      const files = this.db.prepare('SELECT id, audio_path FROM questions WHERE interview_id = ? AND audio_path IS NOT NULL').all(id);
      if (this.db.prepare('DELETE FROM interviews WHERE id = ?').run(id).changes === 0) return null;
      return files;
    });
  }
}

module.exports = { InterviewRecordDatabase };
