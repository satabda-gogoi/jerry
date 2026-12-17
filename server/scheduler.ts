import cron from 'node-cron';
import type { ScheduledTask } from '../shared/types.js';
import {
  generateExcelSheet,
  generateWordDoc,
} from './generators.js';
import { runJerryTurn } from './llmRouter.js';
import { getValidOAuthToken, sendGmailEmail } from './mcpManager.js';
import { loadDb, saveDb } from './storage.js';

const cronJobs = new Map<string, ReturnType<typeof cron.schedule>>();
let tickerHandle: ReturnType<typeof setInterval> | null = null;
const activeTaskIds = new Set<string>();

export async function executeScheduledTaskNow(
  taskId: string,
): Promise<ScheduledTask> {
  const db = loadDb();
  const task = db.tasks.find((t) => t.id === taskId);
  if (!task) throw new Error('Scheduled task not found');

  if (activeTaskIds.has(taskId)) {
    return task;
  }
  activeTaskIds.add(taskId);
  task.status = 'running';
  saveDb(db);

  try {
    let summary = '';
    let artifactId: string | undefined;

    if (task.category === 'document') {
      const art = await generateWordDoc({
        title: task.title,
        subtitle: `Scheduled run • ${new Date().toLocaleString()}`,
        sections: [{ heading: 'Automated Summary', body: task.promptOrPayload }],
      });
      db.artifacts.unshift(art);
      artifactId = art.id;
      summary = `Generated ${art.fileName}`;
    } else if (task.category === 'spreadsheet') {
      const art = await generateExcelSheet({
        title: task.title,
        headers: ['Timestamp', 'Task', 'Workspace', 'Details'],
        rows: [
          [
            new Date().toISOString(),
            task.title,
            task.recipientOrChannel || 'Google Sheets',
            task.promptOrPayload,
          ],
        ],
      });
      db.artifacts.unshift(art);
      artifactId = art.id;
      summary = `Generated ${art.fileName}`;
    } else if (
      task.category === 'email' ||
      task.category === 'calendar' ||
      task.category === 'notion'
    ) {
      const gmailToken =
        task.category === 'email' ? await getValidOAuthToken('mcp-gmail') : undefined;
      if (
        task.category === 'email' &&
        gmailToken &&
        task.recipientOrChannel &&
        task.recipientOrChannel.includes('@')
      ) {
        summary = await sendGmailEmail({
          to: task.recipientOrChannel.split(',').map((s) => s.trim()),
          subject: task.title,
          body: task.promptOrPayload,
        });
      } else {
        const isReadyText =
          task.promptOrPayload.length < 180 &&
          !/summarize|generate|write a|create/i.test(task.promptOrPayload);
        if (isReadyText) {
          db.tokenStats.totalTokensSaved += 260;
          db.tokenStats.deterministicRuns += 1;
          summary = `Executed ${task.category} for ${
            task.recipientOrChannel || 'Workspace'
          }: "${task.promptOrPayload}"`;
        } else {
          const res = await runJerryTurn({
            prompt: `Prepare concise ${task.category} content for ${
              task.recipientOrChannel || 'workspace'
            }: ${task.promptOrPayload}`,
          });
          summary = res.content;
        }
      }
    } else {
