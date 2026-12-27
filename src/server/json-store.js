// 로컬 파일 저장소(JSON) — Node 전용. data/agirok.json (gitignore 대상)에 가족 기록을 저장한다.
import { promises as fs } from "node:fs";
import path from "node:path";
import { MemoryStore } from "../core/store.js";

export class JsonFileStore extends MemoryStore {
  constructor(filePath) {
    super();
    this.filePath = filePath;
    this.loaded = false;
    this.chain = Promise.resolve();
  }

  async ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const data = JSON.parse(raw);
      if (data && data.families) {
        for (const [code, fam] of Object.entries(data.families)) this.families.set(code, fam);
      }
    } catch (err) {
      if (err.code !== "ENOENT") {
        this.loaded = false;
        throw err;
      }
    }
  }

  async getFamily(code) {
    await this.ensureLoaded();
    return super.getFamily(code);
  }

  async putFamily(code, family) {
    await this.ensureLoaded();
    await super.putFamily(code, family);
    await this.persist();
  }

  persist() {
    const run = this.chain
      .catch(() => {})
      .then(async () => {
        const dir = path.dirname(this.filePath);
        await fs.mkdir(dir, { recursive: true });
        const data = {
          version: 1,
          savedAt: new Date().toISOString(),
          families: Object.fromEntries(this.families),
        };
        const tmp = `${this.filePath}.${process.pid}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(data), "utf8");
        await fs.rename(tmp, this.filePath);
      });
    this.chain = run;
    return run;
  }
}
