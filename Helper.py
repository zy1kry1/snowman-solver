"""Desktop helper for the Snowman's Lottery (tkinter, no other packages).

The solver is in snow_solver.py; the opening book is read from src/book.js when it is there.
"""

import queue
import threading
import time
import tkinter as tk

import snow_solver as solver

WINDOW_WIDTH = 860
WINDOW_HEIGHT = 600
SETTLE_SECONDS = 0.5  # how long the search may improve its answer before it is shown for good

COLORS = {
    'bg': '#0f0f0f',
    'card_bg': '#1e1e1e',
    'text': '#ffffff',
    'text_secondary': '#b0b0b0',
    'accent': '#4a90e2',
    'warning': '#e0b040',
    'border': '#404040',
    'tile_closed': '#2d2d2d',
    'tile_rec': '#d9691e',
    'impossible': '#6a6a6a',
}
ITEM_FILL = {solver.COMMON: '#3a3a3a', solver.RED: '#6b2531', solver.CASE: '#c98a1b'}
ITEM_NAME = {solver.COMMON: 'обычный', solver.RED: 'красный', solver.CASE: 'кейс'}
ITEM_LETTER = {solver.COMMON: '•', solver.RED: 'К', solver.CASE: 'КЕЙС'}
BORDER_COLOR = {solver.GRAY_BORDER: '#b0b0b0', solver.RED_BORDER: '#fe485e', solver.ORANGE_BORDER: '#ff951a'}
BORDER_NAME = {solver.GRAY_BORDER: 'серая', solver.RED_BORDER: 'красная', solver.ORANGE_BORDER: 'оранжевая'}
# Dashes per side and the drawn part of each, so that the border does not depend on colour
# alone. Drawn by hand: on Windows tkinter shows every dash pattern of a thick line as dots.
BORDER_DASH = {solver.GRAY_BORDER: (9, 0.35), solver.RED_BORDER: (5, 0.6), solver.ORANGE_BORDER: (1, 1)}

# Keys 1-9 in reading order: rows are items, columns are borders.
OUTCOMES = [solver.code_of(item, border) for item in range(3) for border in range(3)]


def place(cell):
    return f'({cell // solver.COLS + 1},{cell % solver.COLS + 1})'


def percent(share):
    return 'меньше 1%' if 0 < share < 0.01 else f'{share * 100:.0f}%'


def draw_opened(canvas, x, y, size, code):
    """One opened tile: fill and letter for the item, dashed frame for the border."""
    item, border = solver.item_of(code), solver.border_of(code)
    canvas.create_rectangle(x, y, x + size, y + size, fill=ITEM_FILL[item], outline='')
    inset = 3
    near_x, near_y, far_x, far_y = x + inset, y + inset, x + size - inset, y + size - inset
    count, drawn = BORDER_DASH[border]
    step = (size - 2 * inset) / (count - 1 + drawn)  # a dash at both ends of every side
    for k in range(count):
        a, b = k * step, (k + drawn) * step
        for line in ((near_x + a, near_y, near_x + b, near_y), (near_x + a, far_y, near_x + b, far_y),
                     (near_x, near_y + a, near_x, near_y + b), (far_x, near_y + a, far_x, near_y + b)):
            canvas.create_line(*line, fill=BORDER_COLOR[border], width=3)
    canvas.create_text(x + size / 2, y + size / 2, text=ITEM_LETTER[item], fill=COLORS['text'],
                       font=('Arial', -max(9, int(size * (0.22 if item == solver.CASE else 0.36))), 'bold'))


class SnowmanSolverApp:
    def __init__(self, root):
        self.root = root
        self.cells = [0] * solver.CELLS
        self.undo_stack = []
        self.position = None
        self.recommended = None
        self.selected = None
        self.books = {}
        self.answers = queue.Queue()
        self.request = 0

        root.title('Snowman Solver: помощник для Лотереи Снеговика')
        root.geometry(f'{WINDOW_WIDTH}x{WINDOW_HEIGHT}')
        root.configure(bg=COLORS['bg'])
        self.goal = tk.StringVar(value='mean')
        self.create_widgets()
        root.bind('<Key>', self.on_key)
        self.think()
        root.update_idletasks()
        root.minsize(680, root.winfo_reqheight())  # the buttons must not slide off the window

    # --- Layout ---------------------------------------------------------------

    def create_widgets(self):
        self.hint = tk.Label(self.root, bg=COLORS['card_bg'], fg=COLORS['text'], font=('Arial', 13, 'bold'),
                             anchor='w', justify='left', padx=14, pady=10)
        self.hint.pack(fill='x', padx=14, pady=(14, 8))
        self.hint.bind('<Configure>', lambda e: self.hint.config(wraplength=e.width - 28))

        body = tk.Frame(self.root, bg=COLORS['bg'])
        body.pack(fill='both', expand=True, padx=14, pady=(0, 14))
        panel = tk.Frame(body, bg=COLORS['card_bg'], padx=14, pady=12)
        panel.pack(side='right', fill='y', padx=(14, 0))
        self.board = tk.Canvas(body, bg=COLORS['bg'], highlightthickness=0, cursor='hand2')
        self.board.pack(side='left', fill='both', expand=True)
        self.board.bind('<Configure>', lambda e: self.draw())
        self.board.bind('<Button-1>', self.on_board_click)

        def label(parent, text, **options):
            return tk.Label(parent, text=text, bg=COLORS['card_bg'], fg=COLORS['text_secondary'],
                            font=('Arial', 10), **options)

        label(panel, 'Что открылось (предмет и граница):').pack(anchor='w', pady=(0, 6))
        pad = tk.Frame(panel, bg=COLORS['card_bg'])
        pad.pack()
        for border in range(3):
            label(pad, BORDER_NAME[border]).grid(row=0, column=border + 1)
        for item in range(3):
            label(pad, ITEM_NAME[item]).grid(row=item + 1, column=0, sticky='e', padx=(0, 6))
        for i, code in enumerate(OUTCOMES):
            tile = tk.Canvas(pad, width=58, height=58, bg=COLORS['card_bg'], highlightthickness=0, cursor='hand2')
            draw_opened(tile, 3, 3, 52, code)
            tile.create_text(10, 8, text=str(i + 1), fill=COLORS['text'], font=('Arial', 8), anchor='nw')
            tile.bind('<Button-1>', lambda e, value=code: self.report(value))
            tile.grid(row=i // 3 + 1, column=i % 3 + 1, padx=2, pady=2)

        self.counters = label(panel, '', justify='left')
        self.counters.pack(anchor='w', pady=12)

        for value, text in (('mean', 'Цель: минимум угольков'), ('limit', 'Цель: не больше 10 открытий')):
            tk.Radiobutton(panel, text=text, variable=self.goal, value=value, command=self.think,
                           bg=COLORS['card_bg'], fg=COLORS['text'], selectcolor=COLORS['bg'],
                           activebackground=COLORS['card_bg'], activeforeground=COLORS['text'],
                           font=('Arial', 10), takefocus=0).pack(anchor='w')

        buttons = tk.Frame(panel, bg=COLORS['card_bg'])
        buttons.pack(fill='x', pady=(12, 0))
        for text, command in (('Отменить (Z)', self.undo), ('Очистить клетку (0)', self.clear_cell),
                              ('Новая карта (N)', self.new_card)):
            tk.Button(buttons, text=text, command=command, bg=COLORS['border'], fg=COLORS['text'], relief='flat',
                      font=('Arial', 10), pady=5, takefocus=0).pack(fill='x', pady=2)

    # --- Actions --------------------------------------------------------------

    def change(self, cells, select=None):
        """Every change of the card goes through here, so every change can be undone."""
        self.undo_stack.append(self.cells)
        self.cells = cells
        self.think(select)

    def report(self, code):
        if self.selected is None or self.cells[self.selected] == code:
            return
        cells = list(self.cells)
        cells[self.selected] = code
        self.change(cells)

    def clear_cell(self):
        if self.selected is None or not self.cells[self.selected]:
            return
        cells = list(self.cells)
        cells[self.selected] = 0
        self.change(cells, select=self.selected)

    def new_card(self):
        if any(self.cells):
            self.change([0] * solver.CELLS)

    def undo(self):
        if self.undo_stack:
            self.cells = self.undo_stack.pop()
            self.think()

    def on_key(self, event):
        char = event.char.lower()
        moves = {'Up': (-1, 0), 'Down': (1, 0), 'Left': (0, -1), 'Right': (0, 1)}
        if char and char in '123456789':
            self.report(OUTCOMES[int(char) - 1])
        elif char == '0' or event.keysym in ('Delete', 'BackSpace'):
            self.clear_cell()
        elif char in ('z', 'я', '\x1a'):  # also in the Russian layout, also with Ctrl
            self.undo()
        elif char in ('n', 'т', '\x12'):  # Ctrl+R used to start a new card
            self.new_card()
        elif event.keysym in moves:
            row, col = divmod(self.selected or 0, solver.COLS)
            d_row, d_col = moves[event.keysym]
            self.select((row + d_row) % solver.ROWS * solver.COLS + (col + d_col) % solver.COLS)

    def on_board_click(self, event):
        size, left, top = self.geometry()
        col, row = int((event.x - left) // size), int((event.y - top) // size)
        if 0 <= row < solver.ROWS and 0 <= col < solver.COLS:
            self.select(row * solver.COLS + col)

    def select(self, cell):
        self.selected = cell
        self.draw()
        self.show_hint()

    # --- Thinking -------------------------------------------------------------

    def think(self, select=None):
        """Start the search in a thread; the window stays responsive meanwhile."""
        self.request += 1
        self.position = solver.Position(self.cells)
        self.best = None
        self.recommended = None
        self.selected = select
        if self.position.status == 'open':
            threading.Thread(target=self.search, args=(self.request, self.position, self.goal.get()),
                             daemon=True).start()
            self.root.after(10, self.collect, self.request)
        self.draw()
        self.show_hint()

    def search(self, request, position, goal):
        """Runs in the thread. Sends one answer and never changes it afterwards."""
        if goal not in self.books:
            self.books[goal] = solver.load_book(goal)
        started = time.monotonic()
        best = None
        for best in solver.search(position, goal, self.books[goal]):
            if request != self.request or time.monotonic() - started > SETTLE_SECONDS:
                break
        self.answers.put((request, best))

    def collect(self, request):
        """Runs in the window's thread: waits for the answer to the current request."""
        if request != self.request:
            return
        while not self.answers.empty():
            answered, best = self.answers.get()
            if answered == request:
                self.best = best
                self.recommended = best['cell']
                if self.selected is None:
                    self.selected = best['cell']
                self.draw()
                self.show_hint()
                return
        self.root.after(10, self.collect, request)

    # --- Drawing --------------------------------------------------------------

    def geometry(self):
        width, height = self.board.winfo_width(), self.board.winfo_height()
        size = max(20, min(width / solver.COLS, height / solver.ROWS))
        return size, (width - size * solver.COLS) / 2, (height - size * solver.ROWS) / 2

    def draw(self):
        size, left, top = self.geometry()
        self.board.delete('all')
        gap = 3
        for cell, code in enumerate(self.cells):
            row, col = divmod(cell, solver.COLS)
            x, y = left + col * size + gap, top + row * size + gap
            side = size - 2 * gap
            if code:
                draw_opened(self.board, x, y, side, code)
            else:
                fill = COLORS['tile_rec'] if cell == self.recommended else COLORS['tile_closed']
                self.board.create_rectangle(x, y, x + side, y + side, fill=fill, outline=COLORS['border'])
                text, color = '', COLORS['text']
                if self.position.status == 'open':
                    share = self.position.case_count[cell] / self.position.layouts
                    text = 'точно' if share == 1 else percent(share).replace('меньше ', '<')
                    if share == 0 and cell != self.recommended:
                        text, color = '0', COLORS['impossible']
                self.board.create_text(x + side / 2, y + side / 2, text=text, fill=color,
                                       font=('Arial', -max(10, int(side * 0.25)), 'bold'))
            if cell == self.selected:
                self.board.create_rectangle(x - 1, y - 1, x + side + 1, y + side + 1, outline=COLORS['accent'], width=3)

    def show_hint(self):
        position, color = self.position, COLORS['text']
        if position.status == 'conflict':
            text, color = 'Такой карты не бывает. Проверьте открытые клетки или отмените последний ввод.', COLORS['warning']
        elif position.status == 'done':
            text = f'Карта закрыта: найдены все 4 кейса, открытий: {position.opened}.'
        elif self.best is None:
            text = 'Считаю…'
        else:
            share = position.case_count[self.recommended] / position.layouts
            text = f'Откройте {place(self.recommended)}: ' + ('там точно кейс.' if share == 1 else f'шанс кейса {percent(share)}.')
            if self.selected != self.recommended:
                text = f'Выбрана {place(self.selected)}. Совет: ' + text[0].lower() + text[1:]
        self.hint.config(text=text, fg=color)
        left = '0' if position.status == 'done' else f"≈ {self.best['mean']:.1f}".replace('.', ',') if self.best else '?'
        self.counters.config(text=f'Кейсы: {position.found} из {solver.CASES}\n'
                                  f'Открыто клеток: {position.opened}\nЕщё открытий: {left}')


def main():
    root = tk.Tk()
    SnowmanSolverApp(root)
    root.update_idletasks()
    x = (root.winfo_screenwidth() - WINDOW_WIDTH) // 2
    y = (root.winfo_screenheight() - WINDOW_HEIGHT) // 2
    root.geometry(f'+{x}+{y}')
    root.mainloop()


if __name__ == '__main__':
    main()
