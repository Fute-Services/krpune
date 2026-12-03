import { NavLink, useLocation } from "react-router-dom";
import { useState, useEffect } from "react";
import { MotionConfig, motion } from "framer-motion";

import HomeIcon from "../../assets/home-icon.png";
import LocationIcon from "../../assets/location.png";
import AmenitiesIcon from "../../assets/sparkling.png";
import ProjectIcon from "../../assets/project details.png"
import VrIcon from "../../assets/vr mode.png";

const navItems = [
  { path: "/", icon: HomeIcon, label: "Project Overview" },
  { path: "/location", icon: LocationIcon, label: "Location" },
  { path: "/amenities", icon: AmenitiesIcon, label: "Amenities" },
  { path: "/project_details", icon: ProjectIcon, label: "Inventory" },
  { path: "/vr", icon: VrIcon, label: "VR" },
];

// Labels that need a line break on small screens
const BREAK_LABELS = ["Project Overview", "Project Details"];

// The source icons are black; this turns them white on every screen size.
const WHITE_ICON_FILTER = "brightness(0) invert(1)";
// Same, plus a soft halo for the item the highlight is sitting on.
const ACTIVE_ICON_FILTER = `${WHITE_ICON_FILTER} drop-shadow(0 0 6px rgba(190,225,255,0.75))`;

const GLASS_BACKGROUND =
  "linear-gradient(164deg, rgba(16,92,168,0.34) 20%, rgba(6,36,66,0.62) 100%)";
const GLASS_SHADOW =
  "0 18px 44px rgba(2,12,28,0.45), inset 0 1px 0 rgba(255,255,255,0.28)";
const PILL_BACKGROUND = "linear-gradient(153deg, #407BB6 0%, #76ACE2 100%)";
const PILL_SHADOW =
  "0 8px 22px rgba(64,123,182,0.55), inset 0 1px 0 rgba(255,255,255,0.45)";

// The highlight glides between items instead of easing: a touch of overshoot
// reads as weight, and it settles fast enough to keep up with a moving cursor.
const PILL_SPRING = { type: "spring", stiffness: 420, damping: 34, mass: 0.9 } as const;

export default function Sidebar() {
  const location = useLocation();
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  // ── Screen size detection ──────────────────────────────────────────────────
  const [isMobile, setIsMobile] = useState(false);
  const [isTablet, setIsTablet] = useState(false);

  useEffect(() => {
    const check = () => {
      const w = window.innerWidth;
      setIsMobile(w < 640);
      setIsTablet(w >= 640 && w < 1024);
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  const isSmallScreen = isMobile || isTablet;

  // ── Active index ───────────────────────────────────────────────────────────
  const activeIndex = navItems.findIndex((item) =>
    item.path === "/"
      ? location.pathname === "/"
      : location.pathname.startsWith(item.path)
  );

  const displayIndex = hoveredIndex !== null ? hoveredIndex : activeIndex;

  // Helper — render label with line break if needed
  const renderLabel = (label: string) => {
    if (BREAK_LABELS.includes(label)) {
      const [first, ...rest] = label.split(" ");
      return (
        <>
          {first}
          <br />
          {rest.join(" ")}
        </>
      );
    }
    return label;
  };

  // ─────────────────────────────────────────────────────────────────────────
  // MOBILE / TABLET  →  Bottom Navigation Bar
  // ─────────────────────────────────────────────────────────────────────────
  if (isSmallScreen) {
    const barH  = isMobile ? 64  : 72;
    const pillH = isMobile ? 52  : 60;
    const pillW = isMobile ? 58  : 68;

    return (
      <MotionConfig reducedMotion="user">
        {/* The outer element owns the centring transform; the entrance runs on
            the inner one so the two never fight over `transform`. */}
        <nav
          aria-label="Main"
          style={{
            position: "fixed",
            bottom: isMobile ? "14px" : "18px",
            left: "50%",
            transform: "translateX(-50%)",
            width: isMobile ? "calc(100vw - 28px)" : "calc(100vw - 60px)",
            maxWidth: isMobile ? "380px" : "520px",
            height: `${barH}px`,
            zIndex: 1000,
          }}
        >
          <motion.div
            initial={{ opacity: 0, y: 28 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1], delay: 0.1 }}
            style={{
              position: "relative",
              width: "100%",
              height: "100%",
              borderRadius: "22px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-evenly",
              padding: "0 6px",
              background: GLASS_BACKGROUND,
              border: "1px solid rgba(255,255,255,0.28)",
              boxShadow: GLASS_SHADOW,
              backdropFilter: "blur(16px) saturate(140%)",
              WebkitBackdropFilter: "blur(16px) saturate(140%)",
              overflow: "hidden",
              boxSizing: "border-box",
            }}
          >
            {/* Glass reflection top */}
            <div
              style={{
                position: "absolute",
                top: 0, left: 0,
                width: "100%", height: "45%",
                background: "linear-gradient(to bottom, rgba(255,255,255,0.16), transparent)",
                pointerEvents: "none",
              }}
            />

            {navItems.map((item, index) => {
              const isHighlighted = index === displayIndex;
              return (
                <NavLink
                  key={item.path}
                  to={item.path}
                  end={item.path === "/"}
                  onMouseEnter={() => setHoveredIndex(index)}
                  onMouseLeave={() => setHoveredIndex(null)}
                  onTouchStart={() => setHoveredIndex(index)}
                  onTouchEnd={() => setHoveredIndex(null)}
                  style={{
                    position: "relative",
                    zIndex: 1,
                    flex: "1 1 0",
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "3px",
                    textDecoration: "none",
                    WebkitTapHighlightColor: "transparent",
                  }}
                >
                  {/* Active pill — one shared element, so it slides from the
                      old item to the new one rather than blinking across. */}
                  {isHighlighted && (
                    <motion.div
                      layoutId="sidebar-pill-mobile"
                      transition={PILL_SPRING}
                      style={{
                        position: "absolute",
                        top: "50%",
                        left: "50%",
                        marginTop: `${-pillH / 2}px`,
                        marginLeft: `${-pillW / 2}px`,
                        width: `${pillW}px`,
                        height: `${pillH}px`,
                        borderRadius: "16px",
                        background: PILL_BACKGROUND,
                        border: "1px solid rgba(255,255,255,0.45)",
                        boxShadow: PILL_SHADOW,
                        zIndex: -1,
                      }}
                    />
                  )}

                  <img
                    src={item.icon}
                    alt=""
                    style={{
                      width: isMobile ? "20px" : "22px",
                      height: isMobile ? "20px" : "22px",
                      transition: "transform 0.35s cubic-bezier(0.22, 1, 0.36, 1), filter 0.35s ease",
                      transform: isHighlighted ? "translateY(-1px) scale(1.14)" : "scale(1)",
                      filter: isHighlighted ? ACTIVE_ICON_FILTER : WHITE_ICON_FILTER,
                      flexShrink: 0,
                    }}
                  />

                  {/* Label */}
                  <span
                    style={{
                      fontSize: isMobile ? "8px" : "9px",
                      letterSpacing: "1px",
                      color: "white",
                      opacity: isHighlighted ? 1 : 0.72,
                      transition: "opacity 0.3s ease",
                      textAlign: "center",
                      lineHeight: "10px",
                      whiteSpace: "normal",
                    }}
                  >
                    {renderLabel(item.label)}
                  </span>
                </NavLink>
              );
            })}
          </motion.div>
        </nav>
      </MotionConfig>
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // DESKTOP  →  Left sidebar
  // ─────────────────────────────────────────────────────────────────────────
  return (
    <MotionConfig reducedMotion="user">
      {/* Positioning (including the vertical centring transform) stays on this
          element; the entrance animates the panel inside it. */}
      <nav
        aria-label="Main"
        className="fixed top-1/2 left-[90px] -translate-y-1/2 w-[80px] h-[420px] z-[1000]"
      >
        <motion.div
          initial={{ opacity: 0, x: -28 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1], delay: 0.1 }}
          className="relative w-full h-full flex flex-col items-center gap-8 rounded-[22px] pt-5 overflow-hidden"
          style={{
            background: GLASS_BACKGROUND,
            border: "1px solid rgba(255, 255, 255, 0.28)",
            boxShadow: GLASS_SHADOW,
            backdropFilter: "blur(14px) saturate(140%)",
            WebkitBackdropFilter: "blur(14px) saturate(140%)",
          }}
        >
          {/* GLASS REFLECTION */}
          <div className="absolute top-0 left-0 w-full h-[34%] bg-gradient-to-b from-white/[0.16] to-transparent pointer-events-none" />

          {/* ACTIVE GLASS SLIDER — items are 50px tall with a 32px gap, so the
              highlight steps 82px to stay centred on each one. */}
          <motion.div
            className="absolute left-[6.5px] top-[10px] w-[65px] h-[70px] rounded-[18px]"
            initial={false}
            animate={{ y: Math.max(displayIndex, 0) * 82, opacity: displayIndex < 0 ? 0 : 1 }}
            transition={PILL_SPRING}
            style={{
              background: PILL_BACKGROUND,
              border: "1px solid rgba(255,255,255,0.45)",
              boxShadow: PILL_SHADOW,
            }}
          />

          {/* NAV ITEMS */}
          {navItems.map((item, index) => {
            const isHighlighted = index === displayIndex;
            return (
              <NavLink
                key={item.path}
                to={item.path}
                end={item.path === "/"}
                onMouseEnter={() => setHoveredIndex(index)}
                onMouseLeave={() => setHoveredIndex(null)}
                className="group relative z-10 w-[50px] h-[50px] flex flex-col items-center justify-center gap-2 rounded-[14px] outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-4 focus-visible:ring-offset-transparent"
              >
                <img
                  src={item.icon}
                  alt=""
                  className={`w-[24px] h-[24px] transition-[transform,filter] duration-300 ease-out group-active:scale-95
                    ${isHighlighted ? "scale-[1.14] -translate-y-px" : "scale-100"}`}
                  style={{ filter: isHighlighted ? ACTIVE_ICON_FILTER : WHITE_ICON_FILTER }}
                />
                <span
                  className={`text-[9px] tracking-[1.5px] text-white text-center leading-[12px] transition-opacity duration-300
                    ${isHighlighted ? "opacity-100" : "opacity-70"}`}
                >
                  {renderLabel(item.label)}
                </span>
              </NavLink>
            );
          })}
        </motion.div>
      </nav>
    </MotionConfig>
  );
}
