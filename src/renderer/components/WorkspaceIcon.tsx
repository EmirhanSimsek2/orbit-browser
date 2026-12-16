import React from 'react';
import {
  Bookmark,
  BookOpen,
  Briefcase,
  Calendar,
  Camera,
  Code2,
  Coffee,
  Compass,
  Cpu,
  CreditCard,
  Database,
  FileText,
  Film,
  Flame,
  Folder,
  Gamepad2,
  Globe,
  GraduationCap,
  Headphones,
  Heart,
  Home,
  Inbox,
  Layers,
  Lock,
  Mail,
  MessageCircle,
  Moon,
  Music,
  PenTool,
  Rocket,
  Shield,
  ShoppingBag,
  Sparkles,
  Star,
  Sun,
  Terminal,
  TrendingUp,
  Users,
  Wrench,
  Zap,
} from 'lucide-react';
import type { WorkspaceIconType } from '../../shared/types';

const ICON_MAP: Record<
  string,
  React.ComponentType<{ size?: number; strokeWidth?: number; style?: React.CSSProperties }>
> = {
  compass: Compass,
  home: Home,
  briefcase: Briefcase,
  mail: Mail,
  inbox: Inbox,
  'message-circle': MessageCircle,
  'book-open': BookOpen,
  'graduation-cap': GraduationCap,
  'code-2': Code2,
  terminal: Terminal,
  database: Database,
  cpu: Cpu,
  layers: Layers,
  rocket: Rocket,
  sparkles: Sparkles,
  'pen-tool': PenTool,
  calendar: Calendar,
  'file-text': FileText,
  folder: Folder,
  bookmark: Bookmark,
  'shopping-bag': ShoppingBag,
  'credit-card': CreditCard,
  'trending-up': TrendingUp,
  users: Users,
  globe: Globe,
  music: Music,
  headphones: Headphones,
  film: Film,
  camera: Camera,
  'gamepad-2': Gamepad2,
  coffee: Coffee,
  heart: Heart,
  star: Star,
  flame: Flame,
  zap: Zap,
  shield: Shield,
  lock: Lock,
  wrench: Wrench,
  sun: Sun,
  moon: Moon,
};

interface WorkspaceIconProps {
  iconType: WorkspaceIconType;
  icon: string;
  color?: string | null;
  size?: number;
}

export const WorkspaceIcon: React.FC<WorkspaceIconProps> = ({
  iconType,
  icon,
  color,
  size = 15,
}) => {
  if (iconType === 'emoji') {
    return (
      <span style={{ fontSize: size, lineHeight: 1 }} aria-hidden="true">
        {icon}
      </span>
    );
  }
  const IconComp = ICON_MAP[icon] ?? Compass;
  return (
    <IconComp
      size={size}
      strokeWidth={1.85}
      style={color ? { color } : undefined}
    />
  );
};
