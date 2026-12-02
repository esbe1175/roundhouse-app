import Icon from "./Icon";
import "./native-select.css";

// Keep native selection, labels and keyboard behavior; only its decorative
// arrow comes from the same Iconoir component as our other dropdowns.
export default function NativeSelect({ children, className = "", wrapperClassName = "", ...props }) {
  return (
    <span className={`rh-native-select ${wrapperClassName}`}>
      <select className={className} {...props}>
        {children}
      </select>
      <Icon kind="chevron-down" size={14} className="rh-native-select-chevron" />
    </span>
  );
}
