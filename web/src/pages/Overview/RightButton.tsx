import { useNavigate } from "react-router-dom";
import { MotionConfig, motion } from "framer-motion";
import { Images, Play } from "lucide-react";

// Shared by both buttons. `group` + the ::after sheen gives a band of light
// that crosses the button on hover; it is transform-only.
const BUTTON_CLASS = `
  group relative overflow-hidden
  inline-flex items-center justify-center gap-2
  px-5 md:px-8 py-2 md:py-3
  text-[11px] md:text-sm font-medium tracking-wide text-white
  bg-[linear-gradient(153deg,#407BB6_16.82%,#76ACE2_141.72%)]
  border border-white/30 rounded-full
  shadow-[0_10px_26px_rgba(6,36,66,0.45),inset_0_1px_0_rgba(255,255,255,0.4)]
  transition-shadow duration-300 ease-out
  hover:shadow-[0_14px_34px_rgba(64,123,182,0.6),inset_0_1px_0_rgba(255,255,255,0.5)]
  outline-none focus-visible:ring-2 focus-visible:ring-white/80
  after:content-[''] after:absolute after:inset-y-0 after:left-0 after:w-1/3
  after:bg-[linear-gradient(90deg,transparent,rgba(255,255,255,0.35),transparent)]
  after:-translate-x-[130%] after:skew-x-[-20deg]
  after:transition-transform after:duration-700 after:ease-out
  hover:after:translate-x-[330%]
`;

const HOVER = { y: -2 };
const TAP = { scale: 0.96 };
const SPRING = { type: "spring", stiffness: 420, damping: 26 } as const;

export default function RightButton() {
  const navigate = useNavigate();

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative w-full h-[10vh] flex items-center justify-center">
        <div className="flex items-center gap-3 py-1 lg:py-2.5 px-2 md:px-6">
          <motion.button
            type="button"
            className={BUTTON_CLASS}
            whileHover={HOVER}
            whileTap={TAP}
            transition={SPRING}
            onClick={() => navigate("/walkthrough")}
          >
            <Play className="w-3 h-3 md:w-3.5 md:h-3.5 fill-current" aria-hidden="true" />
            Walkthrough
          </motion.button>

          <motion.button
            type="button"
            className={BUTTON_CLASS}
            whileHover={HOVER}
            whileTap={TAP}
            transition={SPRING}
            onClick={() => navigate("/gallery")}
          >
            <Images className="w-3.5 h-3.5 md:w-4 md:h-4" aria-hidden="true" />
            Gallery
          </motion.button>
        </div>
      </div>
    </MotionConfig>
  );
}
