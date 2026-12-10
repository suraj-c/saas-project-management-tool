export interface SendNotificationEmailJob {
  notificationId: string;
  to: string;
  recipientName: string;
  eventType: string;
  payload: Record<string, unknown>;
  webUrl: string;
}

/** Pure renderer so it can be unit-tested without a queue. */
export function renderNotificationEmail(job: SendNotificationEmailJob): { subject: string; text: string } {
  const title = String(job.payload.taskTitle ?? 'a task');
  const actor = String(job.payload.actorName ?? 'A teammate');
  const link = job.payload.projectId && job.payload.boardId
    ? `${job.webUrl}/projects/${job.payload.projectId}/boards/${job.payload.boardId}?task=${job.payload.taskId}`
    : job.webUrl;
  switch (job.eventType) {
    case 'task.assigned':
      return { subject: `You were assigned: ${title}`, text: `${actor} assigned you to "${title}".\n\n${link}` };
    case 'comment.mentioned':
      return { subject: `${actor} mentioned you on ${title}`, text: `${actor} mentioned you in a comment on "${title}".\n\n${link}` };
    case 'comment.created':
      return { subject: `New comment on ${title}`, text: `${actor} commented on "${title}".\n\n${link}` };
    default:
      return { subject: `Update on ${title}`, text: `${actor} made a change on "${title}".\n\n${link}` };
  }
}
