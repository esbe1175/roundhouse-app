import PlatformSelector from "./PlatformSelector";
import "./quality-selector.css";

export default function QualitySelector({ value = "auto", qualities = [], onChange }) {
  const options = [
    { value: "auto", label: "Auto" },
    ...qualities.map((quality) => ({ value: String(quality.id), label: quality.label })),
  ];
  return (
    <PlatformSelector
      value={String(value)}
      options={options}
      onChange={onChange}
      ariaLabel="Video quality"
      showIcon={false}
      className="rh-quality-selector"
      menuClassName="rh-quality-selector-menu"
    />
  );
}
