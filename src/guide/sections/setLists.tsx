import { Shot } from '../Shot';
import { A, H2, List, Note } from '../prose';
import { SHOT_H, SHOT_W, type GuideShot } from '../manifest';

const LIST: GuideShot = {
  src: '/guide/19-set-list.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'The SET LISTS tab with seven patches in a list called Friday gig',
  caption: 'The SET LISTS tab: the patches in the order you play them, with the slot of each one.',
};

const STAGE: GuideShot = {
  src: '/guide/20-set-list-stage.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'The stage view with the patch name Scotland Kiss in large type, PREV and NEXT buttons and the set list',
  caption: 'The stage view: the patch you are on, two big buttons and the list.',
};

const FIND: GuideShot = {
  src: '/guide/17-find-by-gear.png',
  width: SHOT_W,
  height: SHOT_H,
  alt: 'Searching for plexi shows two patches with that name and one that uses a plexi-style amp',
  caption: 'Type "plexi" and you also get Mr. Brown, which has no plexi in its name but uses such an amp.',
};

export function SetListsBody() {
  return (
    <>
      <p>
        A <strong>set list</strong> is an ordered list of patches that you make
        for a gig or a practice. You step through it with one button instead of
        hunting for slots. Open the <strong>PATCHES</strong> button in the top
        bar (see <A href="/guide/managing-patches">Managing patches</A>). The
        patch manager has two tabs: <strong>PATCHES</strong> and{' '}
        <strong>SET LISTS</strong>.
      </p>

      <H2>Make a list and add patches</H2>
      <p>
        In the <strong>SET LISTS</strong> tab, press <strong>NEW</strong> and
        give the list a name. You can have several lists. <strong>RENAME</strong>
        , <strong>DUPLICATE</strong> and <strong>DELETE</strong> work on the
        list you have chosen, and that list is the active one.
      </p>
      <p>
        Then go to the <strong>PATCHES</strong> tab and select one or more
        patches (click, shift-click for a range, ctrl-click to add one at a
        time). Press <strong>ADD TO SET LIST</strong>. They are added to the end
        of the active list. The same patch may be in a list more than once.
      </p>
      <p>
        Each entry is a pedal slot plus the patch name the app remembered when
        you added it.
      </p>
      <Shot shot={LIST} priority />

      <H2>Play through the list</H2>
      <List>
        <li>
          Click an entry to select it. <strong>JUMP</strong> (or a double-click)
          tells the pedal to switch to that patch, and loads it in the editor,
          like <strong>ACTIVATE</strong>. It needs a connected pedal. The app
          only sends a patch change. Nothing is written to the pedal.
        </li>
        <li>
          <strong>PREV</strong> and <strong>NEXT</strong> step through the list
          from the patch the pedal is on, also when you changed patch with the
          pedal&apos;s own footswitches. They stop at the ends of the list.
        </li>
      </List>

      <H2>Change the order</H2>
      <List>
        <li>Drag a row to a new place. On a touch screen, drag by the grip on the left of the row.</li>
        <li>Or select a row and press Alt+Up or Alt+Down, or use the <strong>UP</strong> and <strong>DOWN</strong> buttons.</li>
        <li>
          <strong>REMOVE</strong> takes the selected entry out of the list (the
          patch itself stays on the pedal). <strong>UNDO</strong> brings back
          the last changes.
        </li>
      </List>

      <H2>When a slot has changed</H2>
      <p>
        A list remembers a name, but the pedal can change. If a slot no longer
        holds what you added, the entry shows a warning:
      </p>
      <List>
        <li>
          <strong>changed</strong>: the slot now holds a patch with another
          name.
        </li>
        <li>
          <strong>moved</strong>: the patch with that name is now in another
          slot. <strong>FOLLOW</strong> goes there.
        </li>
        <li>
          <strong>erased</strong>: the slot is now a blank INIT patch.
        </li>
      </List>
      <p>
        <strong>ACCEPT NAME</strong> takes the new name for that entry, and{' '}
        <strong>FIX ALL</strong> does it for every entry. When the pedal is not
        connected, or the names are not loaded yet, nothing is flagged. A warning
        never stops a jump.
      </p>

      <H2>Stage view</H2>
      <p>
        <strong>STAGE</strong> opens a big full-screen view for playing live. It
        shows the current patch name in large type, big <strong>PREV</strong> and{' '}
        <strong>NEXT</strong> buttons, and the whole list below. These keys work:
      </p>
      <List>
        <li>Right, Down or Page Down: next patch.</li>
        <li>Left, Up or Page Up: previous patch.</li>
      </List>
      <p>
        A Bluetooth page-turner pedal sends these keys, so it can step through
        your set with your foot. <strong>EXIT STAGE</strong> takes you back.
      </p>
      <Shot shot={STAGE} />

      <H2>Keep a copy</H2>
      <Note title="Saved in this browser only">
        Set lists and favourites are kept in the browser&apos;s storage on this
        computer. They are never written to the pedal and never sent anywhere.
        Clearing site data, or using another browser or computer, loses them.
      </Note>
      <p>
        <strong>EXPORT</strong> saves your lists to a JSON file.{' '}
        <strong>IMPORT</strong> brings a file back. It adds the lists in the file
        and never replaces the ones you have. If a name is already used, the new
        one gets (2) after it.
      </p>
      <p>
        If the browser cannot save (private mode, full storage, or storage turned
        off), a red notice tells you that changes will be lost when the tab
        closes, and offers <strong>EXPORT</strong>. If saved data cannot be read,
        the app says so, keeps a copy of it under a separate key, and starts
        empty.
      </p>

      <H2>Favourites</H2>
      <p>
        Press the star on a patch row to mark it as a favourite. In the{' '}
        <strong>PATCHES</strong> tab, the <strong>FAVOURITE</strong> button does
        it for the whole selection. Favourites are saved in the browser the same
        way as set lists. A star belongs to the slot, not to the patch: if you
        rearrange patches, the star stays on the slot where you put it.
      </p>

      <H2>Filters</H2>
      <p>
        Above the patch list there are live filters. They apply while you type
        or switch them, and they combine: a patch must match all of them to be
        shown.
      </p>
      <List>
        <li>
          The <strong>search box</strong>. While you type in it, the bank list on
          the left is ignored, as before. It finds patches by name or slot, and
          also by the gear they use: type an amp or effect name such as
          &quot;JCM800&quot; or a real product it is based on such as
          &quot;Marshall&quot;, with no need to know the block. Patches whose
          name matches come first. Patches found only through their gear come
          after them, under a heading, and each shows the block and model that
          matched, like <strong>AMP · JCM800</strong>. Only blocks that are
          switched on count, unless you tick the toggle below. Text shorter than
          3 letters never searches gear, so a short word does not fill the
          list.
        </li>
        <li>
          <strong>FAVOURITES</strong>: only starred patches.
        </li>
        <li>
          <strong>IN SET LIST</strong>: patches in any list, or in one list you
          pick.
        </li>
        <li>
          <strong>GEAR</strong>: pick a block such as AMP, DST, DLY or RVB, and
          optionally a model, for example AMP with one chosen amp. &quot;Any
          model&quot; means only that the block is switched on. You can add
          several gear filters. By default only blocks that are switched on
          count. A toggle includes blocks that are switched off too.
        </li>
        <li>The bank list on the left.</li>
      </List>
      <p>
        A count shows how many patches match, like <strong>12 of 256</strong>.{' '}
        <strong>CLEAR</strong> resets all the filters.
      </p>
      <Shot shot={FIND} />

      <H2>Patches that use this pedal</H2>
      <p>
        On the board, each pedal has a small magnifier button next to its
        round <strong>i</strong> button (on a phone, open the pedal and press{' '}
        <strong>FIND PATCHES WITH THIS</strong>). It opens the Patches sheet
        with a GEAR filter for that block and model, for example{' '}
        <strong>AMP: JCM800</strong>. Remove it with its chip or with{' '}
        <strong>CLEAR</strong>, like any other filter. You can reach it with
        the Tab key as well.
      </p>
      <p>
        The app knows the gear of a patch once it has read the patches from the
        pedal when you connect (it also remembers this in the browser). Patches
        not read yet are counted and mentioned next to the filter, also when you
        search by gear name: those patches cannot be found until they are read.
      </p>

      <H2>Without a pedal</H2>
      <p>
        You can build, rename and export lists with no pedal connected. Only{' '}
        <strong>JUMP</strong>, <strong>PREV</strong>, <strong>NEXT</strong> and
        the slot warnings and gear filters need the pedal.
      </p>
    </>
  );
}
