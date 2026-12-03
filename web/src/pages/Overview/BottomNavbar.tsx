import { useNavigate, useLocation } from "react-router-dom";
import { MotionConfig, motion } from "framer-motion";

const TABS = [
  { label: "Sustainability", path: "/sustainability" },
  { label: "Concept Summary", path: "/concept_summary" },
];

const SPRING = { type: "spring", stiffness: 420, damping: 26 } as const;

export default function BottomNavbar() {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative w-full h-[10vh] flex items-center justify-center">
        {/* Glass Container */}
        <div
          className="flex items-center gap-3 py-1 md:py-2.5 px-2 md:px-6
            bg-[linear-gradient(164deg,rgba(16,92,168,0.3)_20%,rgba(6,36,66,0.55)_100%)]
            border border-white/25 backdrop-blur-md
            shadow-[0_18px_44px_rgba(2,12,28,0.45),inset_0_1px_0_rgba(255,255,255,0.28)]
            rounded-full"
        >
          {TABS.map((tab) => {
            const active = location.pathname === tab.path;
            return (
              <motion.button
                key={tab.path}
                type="button"
                aria-current={active ? "page" : undefined}
                whileHover={{ y: -2 }}
                whileTap={{ scale: 0.96 }}
                transition={SPRING}
                className={`px-5 md:px-8 py-2 md:py-3 text-[11px] md:text-sm font-medium tracking-wide text-white
                  border rounded-full
                  transition-[box-shadow,background-color] duration-300 ease-out
                  outline-none focus-visible:ring-2 focus-visible:ring-white/80
                  ${active
                    ? "bg-[#0a2647] border-sky-100/40 shadow-[inset_0_2px_8px_rgba(0,0,0,0.45)]"
                    : "bg-[linear-gradient(153deg,#407BB6_16.82%,#76ACE2_141.72%)] border-white/30 shadow-[0_8px_20px_rgba(6,36,66,0.4),inset_0_1px_0_rgba(255,255,255,0.4)] hover:shadow-[0_12px_28px_rgba(64,123,182,0.6),inset_0_1px_0_rgba(255,255,255,0.5)]"}`}
                onClick={() => navigate(tab.path)}
              >
                {tab.label}
              </motion.button>
            );
          })}
        </div>
      </div>
    </MotionConfig>
  );
}
