import { useId, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { ChevronUp } from 'lucide-react';

const EASE_OUT = [0.22, 1, 0.36, 1] as const;
const PILL_SPRING = { type: 'spring', stiffness: 420, damping: 34 } as const;

interface VRLink {
  label: string;
  url: string;
}

interface NavbarProps {
  links: VRLink[];
  onSelect: (url: string) => void;
  activeUrl: string;
}

export default function BottomNavbar({ links, onSelect, activeUrl }: NavbarProps) {
  const [isOpen, setIsOpen] = useState(false);
  // Each level page mounts its own bar, and two are on screen together during
  // the route crossfade — a per-instance id keeps their highlights apart.
  const pillId = useId();
  const navigate = useNavigate();
  const location = useLocation();

  const levels = [
    { name: 'Terrace Level', path: '/terrace-level' },
    { name: 'Podium Level', path: '/podium-level' },
    { name: 'Lobby Reception', path: '/lobby-reception' },
    { name: 'Ground Level', path: '/ground-level' },
  ];

  const currentLevel = levels.find(l => l.path === location.pathname)?.name || "Levels";

  return (
    <MotionConfig reducedMotion="user">
      {/* Responsive Container (Figma Auto-Layout Equivalent):
        - w-max: "Hug Contents" horizontally.
        - left-1/2 & -translate-x-1/2: Perfectly centers the hugging container.
        - max-w-[96vw]: Ensures it never overflows the physical screen.
      */}
      <div className="fixed z-[1000] flex items-center bottom-2 md:bottom-4 lg:bottom-6 left-1/2 -translate-x-1/2 w-max max-w-[96vw] gap-1 md:gap-2 lg:gap-3 lg:items-end">

        {/* Level Switcher (Fixed width shrink-0 to protect its layout) */}
        <div className="relative flex-shrink-0">
          
          {/* Dropdown Menu — rises out of the toggle, nearest item first. */}
          <AnimatePresence>
          {isOpen && (
            <motion.div
              className="absolute bottom-[115%] left-0 w-[110px] md:w-[130px] lg:w-full flex flex-col gap-1 md:gap-1.5 lg:gap-2"
              initial="closed"
              animate="open"
              exit="closed"
              variants={{
                open: { transition: { staggerChildren: 0.05, staggerDirection: -1 } },
                closed: { transition: { staggerChildren: 0.03 } },
              }}
            >
              {levels.map((level) => (
                <motion.button
                  key={level.path}
                  variants={{
                    open: { opacity: 1, y: 0, transition: { duration: 0.3, ease: EASE_OUT } },
                    closed: { opacity: 0, y: 12, transition: { duration: 0.15 } },
                  }}
                  onClick={() => { navigate(level.path); setIsOpen(false); }}
                  className={`
                    px-2 py-1.5 text-[9px] md:px-3 md:py-2 md:text-[10px] lg:px-6 lg:py-3 lg:text-sm font-medium text-center
                    bg-[linear-gradient(179deg,rgba(16,92,168,0.16)_1.11%,rgba(6,36,66,0.57)_110.86%)]
                    backdrop-blur-[6.6px] rounded-[16px] md:rounded-[20px] lg:rounded-[25.163px]
                    border border-white/15 shadow-[0_8px_22px_rgba(2,12,28,0.4)]
                    transition-[filter] duration-200 hover:brightness-125 active:brightness-90
                    ${location.pathname === level.path ? 'ring-1 ring-white/60' : ''}
                  `}
                >
                  {level.name}
                </motion.button>
              ))}
            </motion.div>
          )}
          </AnimatePresence>

          {/* Dropdown Toggle Button */}
          <button
            onClick={() => setIsOpen(!isOpen)}
            aria-expanded={isOpen}
            className="
              h-[36px] px-2 min-w-[90px] gap-1
              md:h-[44px] md:px-4 md:min-w-[130px] md:gap-2
              lg:h-[55px] lg:px-8 lg:min-w-[160px] lg:gap-4
              bg-[linear-gradient(179deg,rgba(16,92,168,0.16)_1.11%,rgba(6,36,66,0.57)_110.86%)]
              backdrop-blur-[6.6px] rounded-[16px] md:rounded-[20px] lg:rounded-[25.163px]
              flex items-center justify-between
              border border-white/15
              text-white shadow-xl transition-[filter,transform] duration-300
              hover:brightness-125 active:scale-[0.97]
            "
          >
            <span className="text-[9px] md:text-[11px] lg:text-sm font-semibold tracking-wide whitespace-nowrap">
              {currentLevel}
            </span>
            <ChevronUp 
              className={`w-3 h-3 md:w-4 md:h-4 lg:w-5 lg:h-5 flex-shrink-0 transition-transform duration-500 ease-out ${isOpen ? 'rotate-180' : ''}`} 
            />
          </button>
        </div>

        {/* VR Links Wrapper 
            - flex-shrink min-w-0: Allows this section to compress and scroll ONLY IF it hits the max-w-[96vw] boundary of the parent.
        */}
        <div className="flex-shrink min-w-0 flex items-center overflow-x-auto scrollbar-hide
          h-[36px] px-1 gap-1
          md:h-[44px] md:px-1.5 md:gap-1.5
          lg:h-[55px] lg:px-2 lg:gap-2 
          border border-white/15
          shadow-2xl bg-[linear-gradient(179deg,rgba(16,92,168,0.16)_1.11%,rgba(6,36,66,0.57)_110.86%)] 
          backdrop-blur-[6.17px] rounded-[16px] md:rounded-[20px] lg:rounded-[25.163px]"
        >
          {links.map((link, index) => {
            const isActive = activeUrl === link.url;
            return (
              <button
                key={index}
                onClick={() => onSelect(link.url)}
                aria-pressed={isActive}
                className={`
                  relative
                  px-2 py-1 text-[9px] 
                  md:px-3 md:py-1.5 md:text-[11px] 
                  lg:px-6 lg:py-3 lg:text-sm 
                  font-medium transition-colors duration-300 whitespace-nowrap flex-shrink-0 
                  rounded-[12px] md:rounded-[16px] lg:rounded-[21.35px]
                  ${isActive ? 'text-white' : 'text-white/75 hover:text-white'}
                `}
              >
                {/* One shared highlight, so it slides to the chosen view. */}
                {isActive && (
                  <motion.span
                    layoutId={pillId}
                    transition={PILL_SPRING}
                    className="absolute inset-0 rounded-[inherit] bg-[rgba(16,92,168,0.55)] border border-white/25 shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]"
                  />
                )}
                <span className="relative">{link.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Hide scrollbar utility for the mobile swipeable links */}
      <style>{`
        .scrollbar-hide::-webkit-scrollbar { display: none; }
        .scrollbar-hide { -ms-overflow-style: none; scrollbar-width: none; }
      `}</style>
    </MotionConfig>
  );
}