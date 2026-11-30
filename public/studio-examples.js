export const studioExamples = {
  sdk: {
    goal: 'Write a quick-start guide for the Fly Sprites JavaScript SDK. Delegate installation and initial setup to one specialist, and checkpoint creation and restoration to another. Use the SDK’s GitHub README as the source. Combine the findings into four concise bullets with source links.',
    tasks: [
      { title: 'SDK setup', assignment: 'Use github_read on README.md to verify installation and initial setup for the Fly Sprites JavaScript SDK. Return the install command, one setup detail, and the source link. Work directly on this part.' },
      { title: 'Checkpoints', assignment: 'Use github_read on README.md to verify how the Fly Sprites JavaScript SDK creates and restores checkpoints. Return the relevant methods, one practical detail, and the source link. Work directly on this part.' },
    ],
  },
  workshop: {
    goal: 'Plan a 45-minute workshop for a small engineering team on writing architecture decision records. Delegate the timed agenda to one specialist and a hands-on exercise to another. Combine their work into a facilitator-ready plan.',
    tasks: [
      { title: 'Workshop agenda', assignment: 'Draft a 45-minute agenda for a small engineering team learning to write architecture decision records. Include an introduction, time for an exercise, and a review. Return the timing and purpose of each segment. Work directly on this part.' },
      { title: 'Hands-on exercise', assignment: 'Design a 20-minute exercise for engineers practicing architecture decision records. Give them a realistic choice, a short decision record template, and two debrief questions. Work directly on this part.' },
    ],
  },
  documentation: {
    goal: 'Recommend a practical way for a small open-source team to keep documentation current. Delegate the comparison of pull request checks and automated link checks to one specialist. Ask another specialist to design a monthly ownership review. Explain when to use each approach and give a three-item checklist to get started.',
    tasks: [
      { title: 'Pull request and link checks', assignment: 'Compare a documentation check in pull requests with automated link checks for a small open-source project. Explain what each catches, who owns it, and how much upkeep it takes. Work directly on this part.' },
      { title: 'Monthly docs review', assignment: 'Design a lightweight monthly review for keeping small open-source project documentation current. Include how to assign ownership, identify stale pages, and decide what to fix first. Work directly on this part.' },
    ],
  },
};
