import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, MotionConfig, motion, type Variants } from 'framer-motion';
import ThemeToggle from '../../components/DayNightToggle/DayNightToggle';
import LocationMap from '../Location/index';
import logo from '../../assets/logo.png';
import { useNavigate } from "react-router-dom";
import "react-toastify/dist/ReactToastify.css";
import broucher from '../../assets/broucher.png'
import brochurePdf from '../../assets/broucher/KRC.pdf';
import metrics from '../../assets/blueprint.png'
import construction from "../../assets/construction.png";
import Rightbutton from "@/pages/Overview/RightButton";

import './style.css';

const EASE_OUT = [0.22, 1, 0.36, 1] as const;

// The right-hand controls arrive one after another rather than all at once.
const controlsStagger: Variants = {
  hidden: {},
  shown: { transition: { staggerChildren: 0.09, delayChildren: 0.35 } },
};

const controlItem: Variants = {
  hidden: { opacity: 0, x: 26 },
  shown: { opacity: 1, x: 0, transition: { duration: 0.6, ease: EASE_OUT } },
};

// The glass pill slides in as one piece, then its buttons pop in turn.
const controlsPill: Variants = {
  hidden: { opacity: 0, x: 26 },
  shown: {
    opacity: 1,
    x: 0,
    transition: { duration: 0.6, ease: EASE_OUT, staggerChildren: 0.08, delayChildren: 0.18 },
  },
};

const pillButton: Variants = {
  hidden: { opacity: 0, scale: 0.8 },
  shown: { opacity: 1, scale: 1, transition: { duration: 0.45, ease: EASE_OUT } },
};

const Home = () => {
  const [isNight, setIsNight] = useState(true);
  const [activeView, setActiveView] = useState('Home');
  const [showPdfModal, setShowPdfModal] = useState(false);

  const navigate = useNavigate();

  const toggleTheme = () => {
    setIsNight(!isNight);
  };

  // Escape closes the brochure, the way any modal is expected to.
  useEffect(() => {
    if (!showPdfModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowPdfModal(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showPdfModal]);

  return (
    <MotionConfig reducedMotion="user">
    <div className="home-page">
      {/* Day / Night background crossfade layers */}
      {activeView !== 'Location' && (
        <>
          <div
            className="home-bg"
            style={{
              backgroundImage: `url(${import.meta.env.BASE_URL}media/home/day_x1f_cwkyrz.png)`,
              opacity: isNight ? 0 : 1,
            }}
          />
          <div
            className="home-bg"
            style={{
              backgroundImage: `url(${import.meta.env.BASE_URL}media/home/C02_2.jpg_vcclaz.jpg)`,
              opacity: isNight ? 1 : 0,
            }}
          />
          {/* Darkens the edges the controls sit on, so they stay legible over
              a bright sky without dimming the building in the middle. */}
          <div className="home-vignette" style={{ opacity: isNight ? 1 : 0.7 }} />
        </>
      )}

      {/* Location Map */}
      {activeView === 'Location' && (
        <LocationMap onViewChange={setActiveView} />
      )}

      {/* Header */}
      {activeView !== 'Location' && (
        <div className="header-wrapper">
          <div className="header-content">
            <div className="header-section">
              <img src={logo} className="header-logo1 ml-[20px]" alt="Raheja Logo" />
            </div>
          </div>
          <div className="white-header1">
            <div className="header-content">
              <div className="header-section">
                <img src={logo} className="header-logo" alt="Raheja Logo" />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Glassmorphic Side Controls */}
      {activeView !== 'Location' && (
        <motion.div
          className="right-controls mr-8 flex flex-col items-center gap-4"
          variants={controlsStagger}
          initial="hidden"
          animate="shown"
        >

          {/* Main Glass Pill Container */}
          <motion.div variants={controlsPill} className="home-controls-pill">

            {/* Key Metrics / Project Info */}
            <motion.div variants={pillButton} className="custom-tooltip-wrapper flex flex-col items-center gap-1.5 group">
              <button
                className="floating-btn"
                onClick={()=>navigate("/projectinfo")}
              >
                <img
                  src={metrics}
                  width={25}
                  alt="Project Info"
                  style={{ filter: "brightness(0) invert(1)" }}
                />
              </button>
              <span className="home-control-label">
                Project Info
              </span>
            </motion.div>

            {/* Corporate Profile */}
            <motion.div variants={pillButton} className="custom-tooltip-wrapper flex flex-col items-center gap-1.5 group">
              <button
                onClick={() => setShowPdfModal(true)}
                className="floating-btn"
              >
                <img src={broucher} width={25} alt="Corporate Profile" />
              </button>
              <span className="home-control-label">
                Corporate<br/>Profile
              </span>
            </motion.div>

            {/* Construction Progress */}
            <motion.div variants={pillButton} className="custom-tooltip-wrapper flex flex-col items-center gap-1.5 group">
              <button
                onClick={()=>navigate("/construction")}
                className="floating-btn"
              >
                <img 
                  src={construction} 
                  width={35} 
                  alt="Construction Progress" 
                  style={{ filter: "brightness(0) invert(1)" }} 
                />
              </button>
              <span className="home-control-label">
                Construction<br/>Progress
              </span>
            </motion.div>
          </motion.div>

          {/* Theme Toggle (Outside the pill) */}
          <motion.div variants={controlItem}>
            <ThemeToggle isNight={isNight} onToggle={toggleTheme} />
          </motion.div>
        </motion.div>
      )}

      <motion.div
        className="absolute bottom-20 md:bottom-[16%] lg:bottom-[5%] left-6 md:left-24 lg:left-16"
        initial={{ opacity: 0, y: 22 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.7, ease: EASE_OUT, delay: 0.5 }}
      >
        <Rightbutton />
      </motion.div>

      {/* Internal PDF Modal. Portalled to <body>: each route renders inside a
          layer with its own stacking context, so left in place the modal sat
          underneath the sidebar no matter how high its z-index was. */}
      {createPortal(
      <AnimatePresence>
      {showPdfModal && (
        <motion.div
          className="pdf-modal-overlay"
          onClick={() => setShowPdfModal(false)}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.25, ease: 'easeOut' }}
        >
          <motion.div
            className="pdf-modal-content"
            role="dialog"
            aria-modal="true"
            aria-label="Corporate Profile"
            onClick={(e) => e.stopPropagation()}
            initial={{ opacity: 0, y: 28, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.98 }}
            transition={{ duration: 0.35, ease: EASE_OUT }}
          >
            <div className="pdf-modal-header">
              <h3>Corporate Profile</h3>
              <div className="pdf-modal-actions">
                {/* iOS Safari renders an iframed PDF as a single unscrollable
                    page, so on an iPad the embed below shows the cover and
                    nothing else. Rather than swap in a PDF renderer, give every
                    platform the same escape hatch: open the file itself, where
                    the OS viewer handles scrolling, zoom, share and print.
                    Verified to work offline — the PDF is precached and the
                    worker's precache route answers this navigation ahead of
                    navigateFallback, so it does not get index.html instead. */}
                <a
                  className="pdf-open-btn"
                  href={brochurePdf}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open full screen
                </a>
                <button className="pdf-close-btn" aria-label="Close" onClick={() => setShowPdfModal(false)}>×</button>
              </div>
            </div>
            <div className="pdf-container">
              <iframe
                src={`${brochurePdf}#toolbar=1&navpanes=0`}
                width="100%"
                height="100%"
                title="Brochure PDF"
              ></iframe>
            </div>
          </motion.div>
        </motion.div>
      )}
      </AnimatePresence>,
      document.body,
      )}

    </div>
    </MotionConfig>
  );
};

export default Home;