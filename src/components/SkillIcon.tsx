import React from 'react';
import {
  Bot,
  CalendarClock,
  Code2,
  FileText,
  Leaf,
  Sparkles,
} from 'lucide-react';

export const SkillIcon: React.FC<{ iconKey?: string; className?: string }> = ({
  iconKey,
  className = 'w-4 h-4 text-[#24211D]',
}) => {
  switch (iconKey) {
    case 'calendar':
      return <CalendarClock className={className} />;
    case 'file-text':
      return <FileText className={className} />;
    case 'leaf':
      return <Leaf className={className} />;
    case 'code':
      return <Code2 className={className} />;
    case 'bot':
      return <Bot className={className} />;
    default:
      return <Sparkles className={className} />;
  }
};
