# The entries, at fixed places, and the firmware's functions (OM-5 Mark II 1.1; their addresses: build.mjs).
# A `call` names the registers and the frame its function returns with: each is read at the function's own `ret`.
	.section .entry,"ax"
	.global _entry
_entry:
	jmp	_card_frame
	.org	8
	jmp	_card_gate
	.org	16
	jmp	_card_put
	.text
	.global	_fw_map, _fw_state, _fw_restore, _fw_put_tracked
_fw_map:
	movm	[d2,d3,a2,a3],(sp)
	add	-4,sp
	mov	d0,a0
	call	FW_MAP,[d2,d3,a2,a3],28
	mov	a0,d0
	add	4,sp
	movm	(sp),[d2,d3,a2,a3]
	rets
_fw_state:
	add	-4,sp
	call	FW_STATE,[],0
	add	4,sp
	rets
_fw_restore:
	movm	[d2,d3,a2,a3],(sp)
	add	-4,sp
	call	FW_RESTORE,[d2,d3,a2],20
	add	4,sp
	movm	(sp),[d2,d3,a2,a3]
	rets
_fw_put_tracked:
	movm	[d2],(sp)
	add	-20,sp
	call	FW_PUT,[d2],24
	add	20,sp
	movm	(sp),[d2]
	rets
