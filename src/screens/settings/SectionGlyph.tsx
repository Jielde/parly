import React from 'react';
import { StyleSheet } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { color, space } from '../../ui';

/** What a section of the settings page holds, as its caption's pictogram. */
export type SectionGlyphName = 'people' | 'languages' | 'earphone' | 'sliders' | 'key' | 'help' | 'history';

/** The strokes of one pictogram, on a 24 by 24 grid. */
function drawing(name: SectionGlyphName): React.JSX.Element {
  switch (name) {
    case 'people':
      return (
        <>
          <Circle cx={9} cy={8} r={3.2} />
          <Path d="M3 20v-1a6 6 0 0 1 12 0v1" />
          <Path d="M15.5 5.2a3.2 3.2 0 0 1 0 5.6" />
          <Path d="M17.5 13.6a6 6 0 0 1 3.5 5.4v1" />
        </>
      );
    case 'languages':
      return (
        <>
          <Path d="M4 5h9a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 13 13H8l-3 3v-3H4a1.5 1.5 0 0 1-1.5-1.5v-5A1.5 1.5 0 0 1 4 5z" />
          <Path d="M17.5 9H20a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 20 17h-1v3l-3-3h-4" />
        </>
      );
    case 'earphone':
      return (
        <>
          <Path d="M4 14v-2a8 8 0 0 1 16 0v2" />
          <Rect x={3} y={14} width={4.5} height={7} rx={2} />
          <Rect x={16.5} y={14} width={4.5} height={7} rx={2} />
        </>
      );
    case 'sliders':
      return (
        <>
          <Path d="M4 8h7M16 8h4M4 16h4M13 16h7" />
          <Circle cx={13.5} cy={8} r={2.5} />
          <Circle cx={10.5} cy={16} r={2.5} />
        </>
      );
    case 'key':
      return (
        <>
          <Circle cx={8} cy={15} r={4} />
          <Path d="M10.8 12.2L20 3M17 6l2.5 2.5M14.2 8.8l2 2" />
        </>
      );
    case 'help':
      return (
        <>
          <Circle cx={12} cy={12} r={9} />
          <Path d="M9.6 9.6a2.5 2.5 0 1 1 3.7 2.2c-.8.5-1.3 1.1-1.3 2" />
          {/* A dot: the round cap draws it. */}
          <Path d="M12 16.6v.01" />
        </>
      );
    case 'history':
      return (
        <>
          <Path d="M4.6 9a8 8 0 1 1 .5 7" />
          <Path d="M4 4.5V9h4.5" />
          <Path d="M12 8v4l2.5 1.5" />
        </>
      );
  }
}

/**
 * The small line drawing before a section's caption: one hand for all seven
 * (one stroke, round caps, no fill), in the caption's own grey so it marks
 * the section without competing with the colours that mean something on the
 * page. Decorative: the caption beside it says the same thing, so a screen
 * reader skips it.
 */
export function SectionGlyph({ name }: { readonly name: SectionGlyphName }): React.JSX.Element {
  return (
    <Svg
      width={SIZE}
      height={SIZE}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color.fgMuted}
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={styles.glyph}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      {drawing(name)}
    </Svg>
  );
}

const SIZE = 20;

const styles = StyleSheet.create({
  glyph: { marginRight: space.xs },
});
