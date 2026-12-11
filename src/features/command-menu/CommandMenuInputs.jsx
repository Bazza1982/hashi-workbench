/** Shared renderer for backend-owned command text fields. */
export default function CommandMenuInputs({rows,values,onChange,blocked=false}){
  return rows.flat().filter(button=>button.text_input).map(button=><label key={button.button_id} style={{display:'block',marginBlock:'.5rem'}}>
    {button.text_input.label}
    <textarea aria-label={button.text_input.label} rows={3} maxLength={button.text_input.max_length} disabled={blocked}
      style={{display:'block',width:'100%',boxSizing:'border-box',font:'inherit',lineHeight:1.5}}
      value={values[button.button_id] ?? button.text_input.value}
      onChange={event=>onChange(button.button_id,event.target.value)}/>
  </label>);
}
