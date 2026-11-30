export const studioExamples = {
  sdk: {
    goal: 'Write a quick-start guide for the Fly Sprites JavaScript SDK. Delegate installation and client setup to one specialist, and running a first command to another. Verify both parts against the SDK’s GitHub README. Combine their findings into four short bullets with a source link.',
    tools: ['github_read'],
    tasks: [
      { title: 'SDK setup', assignment: 'Read README.md with github_read, using maxChars 3000. Verify the install command and how to initialize the Fly Sprites client. Return two short bullets and the source URL. Work directly on this part.' },
      { title: 'First command', assignment: 'Read README.md with github_read, using maxChars 3000. Find the Quick Start example and verify how it runs a command on a Sprite. Return the command call, what it returns, and the source URL. Work directly on this part.' },
    ],
  },
  workshop: {
    goal: 'Plan a 45-minute workshop for a small engineering team on writing architecture decision records. Delegate the timed agenda to one specialist and a hands-on exercise to another. Combine their work into a facilitator-ready plan.',
    tools: [],
    tasks: [
      { title: 'Workshop agenda', assignment: 'Draft a 45-minute agenda for a small engineering team learning to write architecture decision records. Include an introduction, time for an exercise, and a review. Return the timing and purpose of each segment. Work directly on this part.' },
      { title: 'Hands-on exercise', assignment: 'Design a 20-minute exercise for engineers practicing architecture decision records. Give them a realistic choice, a short decision record template, and two debrief questions. Work directly on this part.' },
    ],
  },
  documentation: {
    goal: 'Recommend a practical way for a small open-source team to keep documentation current. Delegate the comparison of pull request checks and automated link checks to one specialist. Ask another specialist to design a monthly ownership review. Explain when to use each approach and give a three-item checklist to get started.',
    tools: [],
    tasks: [
      { title: 'Pull request and link checks', assignment: 'Compare a documentation check in pull requests with automated link checks for a small open-source project. Explain what each catches, who owns it, and how much upkeep it takes. Work directly on this part.' },
      { title: 'Monthly docs review', assignment: 'Design a lightweight monthly review for keeping small open-source project documentation current. Include how to assign ownership, identify stale pages, and decide what to fix first. Work directly on this part.' },
    ],
  },
};
