import {
  BarChart3,
  Cpu,
  FlaskConical,
  FolderOpen,
  LayoutDashboard,
  SlidersHorizontal,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export interface NavItem {
  id: string;
  path: string;
  label: string;
  description: string;
  icon: LucideIcon;
  /** Key hint shown in the command palette. */
  hint?: string;
}

export const NAV_ITEMS: NavItem[] = [
  {
    id: 'dashboard',
    path: '/',
    label: 'Dashboard',
    description: 'Project overview, robot preview and recent activity',
    icon: LayoutDashboard,
    hint: '1',
  },
  {
    id: 'simulation',
    path: '/simulation',
    label: 'Simulation Lab',
    description: 'Robot viewport, camera controls and joint inspection',
    icon: Cpu,
    hint: '2',
  },
  {
    id: 'training',
    path: '/training',
    label: 'Training Center',
    description: 'PPO configuration, reward shaping and checkpoints',
    icon: SlidersHorizontal,
    hint: '3',
  },
  {
    id: 'environment',
    path: '/environment',
    label: 'Environment Studio',
    description: 'Terrain, friction and initial-state configuration',
    icon: FlaskConical,
    hint: '4',
  },
  {
    id: 'evaluation',
    path: '/evaluation',
    label: 'Evaluation Center',
    description: 'Locomotion and stability metrics, experiment comparisons',
    icon: BarChart3,
    hint: '5',
  },
  {
    id: 'experiments',
    path: '/experiments',
    label: 'Experiments',
    description: 'Experiment list, configuration summaries and reports',
    icon: FolderOpen,
    hint: '6',
  },
];

export const NAV_BY_PATH = new Map(NAV_ITEMS.map((n) => [n.path, n]));

export function titleForPath(pathname: string): string {
  if (pathname.startsWith('/experiments/')) return 'Experiments · Detail';
  return NAV_BY_PATH.get(pathname)?.label ?? 'ZeroWorld';
}
