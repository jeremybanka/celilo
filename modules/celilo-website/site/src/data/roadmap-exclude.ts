// Durable exclusion list for roadmap cards removed per operator review
// The /roadmap skill MUST check this before adding any card during regeneration
// so cut items never resurface.

export interface RoadmapExclusion {
  title: string;
  reason: string;
}

export const roadmapExclusions: RoadmapExclusion[] = [
  {
    title: 'The Publish Pipeline',
    reason: 'Overstated as a v2 completion milestone',
  },
  {
    title: 'The Great Migration',
    reason: 'One-time event, not a feature milestone',
  },
  {
    title: 'One-Command Bootstrap',
    reason: 'Incomplete implementation; not production-ready',
  },
  {
    title: 'The Build Bus',
    reason: 'Not fully operational; infrastructure incomplete',
  },
  {
    title: 'The npm Cache',
    reason: 'Not fully operational; infrastructure incomplete',
  },
  {
    title: 'Systems, not machines',
    reason: 'Architectural shift, not a user-facing feature',
  },
  {
    title: 'Finishing the Migration',
    reason: 'Reactive cleanup work, not a feature front',
  },
  {
    title: 'The Ponytail Pass',
    reason: 'Cleanup activity, not a feature milestone',
  },
];
