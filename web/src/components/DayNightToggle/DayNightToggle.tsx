import { AnimatePresence, motion } from 'framer-motion';
import nightIcon from '../../assets/night_icon.png';

type DayNightToggleProps = {
  isNight: boolean;
  onToggle: () => void;
};

const DayNightToggle = ({ isNight, onToggle }: DayNightToggleProps) => (
  <button
    onClick={onToggle}
    className="floating-btn"
    aria-label={isNight ? 'Switch to day view' : 'Switch to night view'}
    aria-pressed={isNight}
  >
    {/* The outgoing icon spins away as the incoming one spins in, so the
        button visibly turns over with the scene behind it. */}
    <AnimatePresence mode="wait" initial={false}>
      <motion.span
        key={isNight ? 'night' : 'day'}
        initial={{ opacity: 0, rotate: -80, scale: 0.5 }}
        animate={{ opacity: 1, rotate: 0, scale: 1 }}
        exit={{ opacity: 0, rotate: 80, scale: 0.5 }}
        transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
        className="flex items-center justify-center"
      >
        {isNight ? (
          <img src={nightIcon} alt="" className="h-6 w-6 mx-auto" />
        ) : (
          <svg
            xmlns="http://www.w3.org/2000/svg"
            height="24"
            viewBox="0 -960 960 960"
            width="24"
            fill="currentColor"
            className="h-6 w-6 mx-auto"
            aria-hidden="true"
          >
            <path d="M565-395q35-35 35-85t-35-85q-35-35-85-35t-85 35q-35 35-35 85t35 85q35 35 85 35t85-35Zm-226.5 56.5Q280-397 280-480t58.5-141.5Q397-680 480-680t141.5 58.5Q680-563 680-480t-58.5 141.5Q563-280 480-280t-141.5-58.5ZM200-440H40v-80h160v80Zm720 0H760v-80h160v80ZM440-760v-160h80v160h-80Zm0 720v-160h80v160h-80ZM256-650l-101-97 57-59 96 100-52 56Zm492 496-97-101 53-55 101 97-57 59Zm-98-550 97-101 59 57-100 96-56-52ZM154-212l101-97 55 53-97 101-59-57Zm326-268Z"/>
          </svg>
        )}
      </motion.span>
    </AnimatePresence>
  </button>
);

export default DayNightToggle;
