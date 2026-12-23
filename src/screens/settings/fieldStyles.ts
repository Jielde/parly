import { StyleSheet } from 'react-native';
import { color, space } from '../../ui';

/** The text box of the settings page: the names field and the key field are
 *  the same box, wherever on the page each of them sits. */
export const fieldStyles = StyleSheet.create({
  card: {
    paddingVertical: 4,
  },
  input: {
    color: color.fg,
    fontSize: 15,
    paddingHorizontal: space.sm,
    paddingVertical: 12,
    letterSpacing: 0.2,
  },
});
